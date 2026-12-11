//! Owns the device. One worker thread sweeps continuously; UI commands and the
//! HTTP API share the same device lock, so they interleave between segments.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use vna_core::cal::{CalKit, CalMeasurements, Calibration, Standard};
use vna_core::device::{Device, DeviceInfo};
use vna_core::{Sweep, C};

type R<T> = Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Correction {
    /// Software calibration made in this app (raw scans + error terms).
    App,
    /// The calibration stored in and applied by the NanoVNA itself.
    Device,
    /// No correction at all.
    Raw,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SweepConfig {
    pub start: u64,
    pub stop: u64,
    pub points: usize,
    /// Number of sweeps to average (1 = off).
    pub averaging: usize,
    /// One-way port extension in picoseconds.
    pub port_ext_ps: f64,
    pub correction: Correction,
}

impl Default for SweepConfig {
    fn default() -> Self {
        SweepConfig { start: 50_000, stop: 900_000_000, points: 201, averaging: 1, port_ext_ps: 0.0, correction: Correction::Device }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Frame {
    pub seq: u64,
    pub time_ms: u64,
    pub duration_ms: u64,
    /// The correction actually applied, which can differ from the one requested.
    pub correction: Correction,
    pub warning: Option<String>,
    pub averaged: usize,
    pub sweep: Sweep,
}

#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub connected: bool,
    pub device: Option<DeviceInfo>,
    pub running: bool,
    /// A sweep is in progress right now (it finishes even after a pause).
    pub sweeping: bool,
    pub config: SweepConfig,
    pub calibration: Option<CalSummary>,
    pub cal_measured: Vec<Standard>,
    pub cal_measured_points: usize,
    pub api_url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CalSummary {
    pub name: String,
    pub created: String,
    pub start: f64,
    pub stop: f64,
    pub points: usize,
    pub has_thru: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeviceSettings {
    pub power: Option<u8>,
    pub bandwidth_hz: Option<u32>,
    pub battery_mv: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
}

pub struct Engine {
    dev: Mutex<Option<Device>>,
    /// Copy of the connected device's info, so status() never waits for a sweep holding `dev`.
    info: Mutex<Option<DeviceInfo>>,
    sweeping: AtomicBool,
    config: Mutex<SweepConfig>,
    cal: Mutex<Option<Calibration>>,
    meas: Mutex<CalMeasurements>,
    history: Mutex<VecDeque<Sweep>>,
    latest: Mutex<Option<Arc<Frame>>>,
    running: AtomicBool,
    seq: AtomicU64,
    app: OnceLock<AppHandle>,
    cal_dir: PathBuf,
    pub api_url: String,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Engine {
    pub fn new(cal_dir: PathBuf, api_url: String) -> Arc<Engine> {
        let _ = std::fs::create_dir_all(&cal_dir);
        let e = Arc::new(Engine {
            dev: Mutex::new(None),
            info: Mutex::new(None),
            sweeping: AtomicBool::new(false),
            config: Mutex::new(SweepConfig::default()),
            cal: Mutex::new(None),
            meas: Mutex::new(CalMeasurements::default()),
            history: Mutex::new(VecDeque::new()),
            latest: Mutex::new(None),
            running: AtomicBool::new(false),
            seq: AtomicU64::new(0),
            app: OnceLock::new(),
            cal_dir,
            api_url,
        });
        let w = e.clone();
        std::thread::Builder::new().name("sweep".into()).spawn(move || w.worker()).unwrap();
        e
    }

    pub fn attach(&self, app: AppHandle) {
        let _ = self.app.set(app);
    }

    fn emit<S: Serialize + Clone>(&self, event: &str, payload: S) {
        if let Some(a) = self.app.get() {
            let _ = a.emit(event, payload);
        }
    }

    fn worker(&self) {
        loop {
            let ready = self.running.load(Ordering::Relaxed) && lock(&self.info).is_some();
            if !ready {
                std::thread::sleep(Duration::from_millis(40));
                continue;
            }
            if let Err(e) = self.measure() {
                eprintln!("sweep failed: {e}");
                self.emit("device-error", e.clone());
                if e.contains("disconnected") || e.contains("Timed out") {
                    self.drop_device();
                } else {
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        }
    }

    fn drop_device(&self) {
        *lock(&self.dev) = None;
        *lock(&self.info) = None;
        self.running.store(false, Ordering::Relaxed);
        self.emit("status", self.status());
    }

    fn with_dev<T>(&self, f: impl FnOnce(&mut Device) -> R<T>) -> R<T> {
        let mut g = lock(&self.dev);
        let d = g.as_mut().ok_or("Not connected")?;
        let r = f(d);
        if let Err(e) = &r {
            if e.contains("disconnected") {
                *g = None;
                *lock(&self.info) = None;
                self.running.store(false, Ordering::Relaxed);
            }
        }
        r
    }

    // ---- connection -------------------------------------------------------

    pub fn connect(&self, port: Option<String>) -> R<Status> {
        self.running.store(false, Ordering::Relaxed);
        *lock(&self.dev) = None; // release the port first, so reconnecting to the same device works
        *lock(&self.info) = None;
        let dev = Device::open(port.as_deref())?;
        *lock(&self.info) = Some(dev.info.clone());
        *lock(&self.dev) = Some(dev);
        self.running.store(true, Ordering::Relaxed);
        let s = self.status();
        self.emit("status", s.clone());
        Ok(s)
    }

    pub fn disconnect(&self) -> Status {
        self.drop_device();
        self.status()
    }

    pub fn status(&self) -> Status {
        // one lock at a time: guards inside a struct literal live until the end of it
        let device = lock(&self.info).clone();
        let config = lock(&self.config).clone();
        let calibration = lock(&self.cal).as_ref().map(summary);
        let (cal_measured, cal_measured_points) = {
            let m = lock(&self.meas);
            (m.done(), m.freq.len())
        };
        Status {
            connected: device.is_some(),
            device,
            running: self.running.load(Ordering::Relaxed),
            sweeping: self.sweeping.load(Ordering::Relaxed),
            config,
            calibration,
            cal_measured,
            cal_measured_points,
            api_url: self.api_url.clone(),
        }
    }

    pub fn set_running(&self, on: bool) -> Status {
        self.running.store(on, Ordering::Relaxed);
        let s = self.status();
        self.emit("status", s.clone());
        s
    }

    pub fn set_config(&self, mut c: SweepConfig) -> R<Status> {
        if c.start >= c.stop {
            return Err("Start must be below stop".into());
        }
        if !(10_000..=2_700_000_000).contains(&c.start) || c.stop > 2_700_000_000 {
            return Err("Frequency must be between 10 kHz and 2.7 GHz".into());
        }
        c.points = c.points.clamp(11, 10_001);
        c.averaging = c.averaging.clamp(1, 64);
        *lock(&self.config) = c;
        lock(&self.history).clear();
        let s = self.status();
        self.emit("status", s.clone());
        Ok(s)
    }

    // ---- measuring --------------------------------------------------------

    /// Sweep once with the current settings and publish the frame.
    pub fn measure(&self) -> R<Arc<Frame>> {
        self.sweeping.store(true, Ordering::Relaxed);
        if !self.running.load(Ordering::Relaxed) {
            self.emit("status", self.status()); // a single sweep started
        }
        let r = self.measure_inner();
        self.sweeping.store(false, Ordering::Relaxed);
        if !self.running.load(Ordering::Relaxed) {
            // paused mid-sweep or a single sweep: tell the UI the analyzer is idle now
            self.emit("status", self.status());
        }
        r
    }

    fn progress(&self) -> impl FnMut(usize, usize) + '_ {
        move |done, total| self.emit("progress", Progress { done, total })
    }

    fn measure_inner(&self) -> R<Arc<Frame>> {
        let cfg = lock(&self.config).clone();
        let t0 = Instant::now();
        let cal = lock(&self.cal).clone();
        let (correction, warning) = match (&cfg.correction, &cal) {
            (Correction::App, Some(c)) if c.covers(cfg.start as f64, cfg.stop as f64) => (Correction::App, None),
            (Correction::App, Some(_)) => (Correction::Device, Some("Outside the app calibration range, using device cal".to_string())),
            (Correction::App, None) => (Correction::Device, Some("No app calibration loaded, using device cal".to_string())),
            (c, _) => (c.clone(), None),
        };
        let raw = correction != Correction::Device;
        let mut s = self.with_dev(|d| d.sweep_with_progress(cfg.start, cfg.stop, cfg.points, raw, &mut self.progress()))?;
        if correction == Correction::App {
            s = cal.unwrap().apply(&s)?;
        }
        if cfg.port_ext_ps != 0.0 {
            for i in 0..s.len() {
                let ph = 2.0 * std::f64::consts::PI * s.freq[i] * cfg.port_ext_ps * 1e-12;
                s.s11[i] *= C::from_polar(1.0, 2.0 * ph);
                s.s21[i] *= C::from_polar(1.0, ph);
            }
        }
        let averaged = {
            let mut h = lock(&self.history);
            if h.front().is_some_and(|p| p.freq.len() != s.len()) {
                h.clear();
            }
            h.push_back(s.clone());
            while h.len() > cfg.averaging {
                h.pop_front();
            }
            if h.len() > 1 {
                let k = h.len() as f64;
                for i in 0..s.len() {
                    s.s11[i] = h.iter().map(|x| x.s11[i]).sum::<C>() / k;
                    s.s21[i] = h.iter().map(|x| x.s21[i]).sum::<C>() / k;
                }
            }
            h.len()
        };
        let frame = Arc::new(Frame {
            seq: self.seq.fetch_add(1, Ordering::Relaxed) + 1,
            time_ms: now_ms(),
            duration_ms: t0.elapsed().as_millis() as u64,
            correction,
            warning,
            averaged,
            sweep: s,
        });
        *lock(&self.latest) = Some(frame.clone());
        self.emit("frame", frame.clone());
        Ok(frame)
    }

    pub fn latest(&self) -> Option<Arc<Frame>> {
        lock(&self.latest).clone()
    }

    /// Latest frame, or a fresh sweep if none exists yet.
    pub fn latest_or_measure(&self) -> R<Arc<Frame>> {
        match self.latest() {
            Some(f) => Ok(f),
            None => self.measure(),
        }
    }

    // ---- device settings and raw access -------------------------------------

    pub fn settings(&self) -> R<DeviceSettings> {
        self.with_dev(|d| Ok(DeviceSettings { power: d.power().ok(), bandwidth_hz: d.bandwidth_hz().ok(), battery_mv: d.vbat_mv().ok() }))
    }

    pub fn set_power(&self, level: u8) -> R<DeviceSettings> {
        self.with_dev(|d| d.set_power(level))?;
        self.settings()
    }

    pub fn set_bandwidth(&self, hz: u32) -> R<DeviceSettings> {
        self.with_dev(|d| d.set_bandwidth_hz(hz))?;
        lock(&self.history).clear();
        self.settings()
    }

    pub fn command(&self, line: &str) -> R<String> {
        self.with_dev(|d| d.command_timeout(line.trim(), Duration::from_secs(30)))
    }

    pub fn capture_png(&self) -> R<Vec<u8>> {
        let (w, h, rgba) = self.with_dev(|d| d.capture())?;
        vna_core::device::encode_png(w, h, &rgba)
    }

    // ---- app calibration ----------------------------------------------------

    pub fn cal_measure(&self, std: Standard) -> R<Status> {
        let cfg = lock(&self.config).clone();
        // average a few raw sweeps: calibration noise ends up in every later measurement
        let mut acc: Option<Sweep> = None;
        const N: usize = 3;
        for _ in 0..N {
            let s = self.with_dev(|d| d.sweep_with_progress(cfg.start, cfg.stop, cfg.points, true, &mut self.progress()))?;
            match &mut acc {
                None => acc = Some(s),
                Some(a) => {
                    for i in 0..a.len() {
                        a.s11[i] += s.s11[i];
                        a.s21[i] += s.s21[i];
                    }
                }
            }
        }
        let mut a = acc.unwrap();
        a.s11.iter_mut().chain(a.s21.iter_mut()).for_each(|v| *v /= N as f64);
        lock(&self.meas).add(std, &a);
        Ok(self.status())
    }

    pub fn cal_reset_measurements(&self) -> Status {
        *lock(&self.meas) = CalMeasurements::default();
        self.status()
    }

    pub fn cal_compute(&self, kit: CalKit, name: String) -> R<Status> {
        let name = sanitize(&name)?;
        let created = format!("{}", now_ms());
        let cal = Calibration::compute(&lock(&self.meas), &kit, &name, &created)?;
        std::fs::write(self.cal_dir.join(format!("{name}.json")), serde_json::to_string(&cal).unwrap())
            .map_err(|e| format!("Could not save calibration: {e}"))?;
        *lock(&self.cal) = Some(cal);
        lock(&self.config).correction = Correction::App;
        lock(&self.history).clear();
        let s = self.status();
        self.emit("status", s.clone());
        Ok(s)
    }

    pub fn cal_list(&self) -> Vec<CalSummary> {
        let mut v: Vec<CalSummary> = std::fs::read_dir(&self.cal_dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| serde_json::from_str::<Calibration>(&std::fs::read_to_string(e.path()).ok()?).ok())
            .map(|c| summary(&c))
            .collect();
        v.sort_by(|a, b| b.created.cmp(&a.created));
        v
    }

    pub fn cal_load(&self, name: &str) -> R<Status> {
        let p = self.cal_dir.join(format!("{}.json", sanitize(name)?));
        let text = std::fs::read_to_string(&p).map_err(|e| format!("{name}: {e}"))?;
        let cal: Calibration = serde_json::from_str(&text).map_err(|e| format!("{name}: {e}"))?;
        *lock(&self.cal) = Some(cal);
        lock(&self.config).correction = Correction::App;
        lock(&self.history).clear();
        let s = self.status();
        self.emit("status", s.clone());
        Ok(s)
    }

    pub fn cal_delete(&self, name: &str) -> R<Status> {
        std::fs::remove_file(self.cal_dir.join(format!("{}.json", sanitize(name)?))).map_err(|e| e.to_string())?;
        let mut cal = lock(&self.cal);
        if cal.as_ref().is_some_and(|c| c.name == name) {
            *cal = None;
        }
        drop(cal);
        Ok(self.status())
    }

    /// Calibrate the NanoVNA's own memory over the current range (max 101 points on the device).
    pub fn device_cal(&self, step: &str, slot: Option<u8>) -> R<String> {
        let cfg = lock(&self.config).clone();
        if step == "reset" {
            // app scans change the device's own sweep range, which the device cal is taken over
            self.set_running(false);
        }
        self.with_dev(|d| {
            let long = Duration::from_secs(30);
            match step {
                "reset" => {
                    let pts = cfg.points.min(d.info.max_points);
                    d.command(&format!("sweep {} {} {}", cfg.start, cfg.stop, pts))?;
                    d.command("cal reset")
                }
                "open" | "short" | "load" | "thru" | "isoln" => d.command_timeout(&format!("cal {step}"), long),
                "done" => d.command_timeout("cal done", long),
                "save" => d.command(&format!("save {}", slot.ok_or("Choose a slot")?)),
                "recall" => d.command(&format!("recall {}", slot.ok_or("Choose a slot")?)),
                _ => Err(format!("Unknown calibration step '{step}'")),
            }
        })
    }
}

fn summary(c: &Calibration) -> CalSummary {
    CalSummary {
        name: c.name.clone(),
        created: c.created.clone(),
        start: c.freq.first().copied().unwrap_or(0.0),
        stop: c.freq.last().copied().unwrap_or(0.0),
        points: c.freq.len(),
        has_thru: c.et.is_some(),
    }
}

/// Calibration names become file names: keep them to a safe set.
fn sanitize(name: &str) -> R<String> {
    let n = name.trim();
    if n.is_empty() || n.len() > 64 || !n.chars().all(|c| c.is_alphanumeric() || " -_.".contains(c)) || n.starts_with('.') {
        return Err("Name: letters, digits, space, - _ . only (max 64)".into());
    }
    Ok(n.to_string())
}
