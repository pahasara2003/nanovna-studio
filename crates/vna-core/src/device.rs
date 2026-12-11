//! NanoVNA-H (DiSlord firmware 1.2.x) USB-serial shell protocol.
//!
//! Every command is echoed back followed by `\r\n`, and every reply ends with the
//! `ch> ` prompt. `scan` with outmask bit 0x80 returns binary: u16 mask, u16 points,
//! then per point (little endian) u32 freq, f32 s11 re/im, f32 s21 re/im.

use crate::{linear_freqs, Sweep, C};
use serde::Serialize;
use serialport::SerialPort;
use std::io::{Read, Write};
use std::time::{Duration, Instant};

const PROMPT: &[u8] = b"ch> ";
const MASK_FREQ: u16 = 1;
const MASK_S11: u16 = 2;
const MASK_S21: u16 = 4;
const MASK_NO_CAL: u16 = 8;
const MASK_BINARY: u16 = 0x80;

pub type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize)]
pub struct PortInfo {
    pub path: String,
    pub label: String,
    /// USB VID:PID matches the NanoVNA (STM32 virtual COM port).
    pub nanovna: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeviceInfo {
    pub port: String,
    pub board: String,
    pub version: String,
    pub info: String,
    pub max_points: usize,
    pub lcd_width: usize,
    pub lcd_height: usize,
}

pub fn list_ports() -> Vec<PortInfo> {
    let mut out: Vec<PortInfo> = serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| {
            let (label, nanovna) = match &p.port_type {
                serialport::SerialPortType::UsbPort(u) => (
                    u.product.clone().unwrap_or_else(|| format!("USB {:04x}:{:04x}", u.vid, u.pid)),
                    (u.vid == 0x0483 && u.pid == 0x5740) || (u.vid == 0x04b4 && u.pid == 0x0008),
                ),
                // built-in UARTs and Bluetooth are never a NanoVNA
                _ => return None,
            };
            Some(PortInfo { path: p.port_name, label, nanovna })
        })
        .collect();
    out.sort_by_key(|p| !p.nanovna);
    out
}

pub struct Device {
    port: Box<dyn SerialPort>,
    pub info: DeviceInfo,
}

impl Device {
    /// Open `path`, or the first NanoVNA found when `None`.
    pub fn open(path: Option<&str>) -> Result<Device> {
        let path = match path {
            Some(p) => p.to_string(),
            None => list_ports()
                .into_iter()
                .find(|p| p.nanovna)
                .map(|p| p.path)
                .ok_or("No NanoVNA found. Check the USB cable and that you are in the dialout group.")?,
        };
        let port = serialport::new(&path, 115_200)
            .timeout(Duration::from_millis(50))
            .open()
            .map_err(|e| format!("Cannot open {path}: {e}"))?;
        let mut dev = Device {
            port,
            info: DeviceInfo {
                port: path,
                board: String::new(),
                version: String::new(),
                info: String::new(),
                max_points: 101,
                lcd_width: 320,
                lcd_height: 240,
            },
        };
        dev.sync()?;
        let info = dev.command("info")?;
        dev.info.version = dev.command("version")?.trim().to_string();
        dev.info.board = info
            .lines()
            .find_map(|l| l.strip_prefix("Board:"))
            .unwrap_or("NanoVNA")
            .trim()
            .to_string();
        // "Version: 1.2.44 [p:101, IF:12k, ADC:192k, Lcd:320x240]"
        if let Some(p) = field(&info, "p:") {
            dev.info.max_points = p.parse().unwrap_or(101);
        }
        if let Some((w, h)) = field(&info, "Lcd:").and_then(|s| s.split_once('x')) {
            dev.info.lcd_width = w.parse().unwrap_or(320);
            dev.info.lcd_height = h.parse().unwrap_or(240);
        }
        dev.info.info = info;
        Ok(dev)
    }

    /// Get to a clean prompt: firmware may be mid-line or still printing.
    fn sync(&mut self) -> Result<()> {
        let _ = self.port.clear(serialport::ClearBuffer::All);
        self.write(b"\r")?;
        let mut buf = Vec::new();
        self.read_until(&mut buf, |b| b.ends_with(PROMPT), Duration::from_secs(2))
            .map_err(|_| "Device did not answer. Is this a NanoVNA?".to_string())?;
        // drain anything still arriving
        std::thread::sleep(Duration::from_millis(50));
        let _ = self.port.clear(serialport::ClearBuffer::Input);
        Ok(())
    }

    fn write(&mut self, b: &[u8]) -> Result<()> {
        self.port.write_all(b).map_err(|e| format!("Write failed: {e}"))?;
        self.port.flush().map_err(|e| format!("Write failed: {e}"))
    }

    fn read_until(&mut self, buf: &mut Vec<u8>, done: impl Fn(&[u8]) -> bool, timeout: Duration) -> Result<()> {
        let deadline = Instant::now() + timeout;
        let mut chunk = [0u8; 4096];
        while !done(buf) {
            if Instant::now() > deadline {
                return Err("Timed out waiting for the device".into());
            }
            match self.port.read(&mut chunk) {
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => return Err(format!("Device disconnected: {e}")),
            }
        }
        Ok(())
    }

    /// Send a command and wait for its echo; returns bytes already received after the echo.
    fn send(&mut self, cmd: &str) -> Result<Vec<u8>> {
        if cmd.contains(['\r', '\n']) {
            return Err("Command must be a single line".into());
        }
        self.write(format!("{cmd}\r").as_bytes())?;
        let echo = format!("{cmd}\r\n").into_bytes();
        let mut buf = Vec::new();
        self.read_until(&mut buf, |b| find(b, &echo).is_some(), Duration::from_secs(3))?;
        let at = find(&buf, &echo).unwrap() + echo.len();
        Ok(buf.split_off(at))
    }

    /// Run a text command and return its output without echo and prompt.
    pub fn command(&mut self, cmd: &str) -> Result<String> {
        self.command_timeout(cmd, Duration::from_secs(5))
    }

    pub fn command_timeout(&mut self, cmd: &str, timeout: Duration) -> Result<String> {
        let mut buf = self.send(cmd)?;
        self.read_until(&mut buf, |b| b.ends_with(PROMPT), timeout)?;
        buf.truncate(buf.len() - PROMPT.len());
        Ok(String::from_utf8_lossy(&buf).trim_end().to_string())
    }

    /// One firmware scan, at most `max_points`. `raw` skips the device's own calibration.
    pub fn scan(&mut self, start: u64, stop: u64, points: usize, raw: bool) -> Result<Sweep> {
        let mask = MASK_BINARY | MASK_FREQ | MASK_S11 | MASK_S21 | if raw { MASK_NO_CAL } else { 0 };
        // Narrow IF bandwidths take seconds per point batch; allow generously.
        let timeout = Duration::from_secs(10 + points as u64 / 2);
        let mut buf = self.send(&format!("scan {start} {stop} {points} {mask}"))?;
        self.read_until(&mut buf, |b| b.len() >= 4 || b.ends_with(PROMPT), timeout)?;
        if u16::from_le_bytes([buf[0], buf[1]]) != mask {
            // Firmware answered with an error message instead of binary data.
            self.read_until(&mut buf, |b| b.ends_with(PROMPT), Duration::from_secs(2))?;
            let text = String::from_utf8_lossy(&buf[..buf.len() - PROMPT.len()]).trim().to_string();
            return Err(format!("Scan rejected: {text}"));
        }
        let n = u16::from_le_bytes([buf[2], buf[3]]) as usize;
        let need = 4 + n * 20 + PROMPT.len();
        self.read_until(&mut buf, |b| b.len() >= need && b.ends_with(PROMPT), timeout)?;
        parse_scan_bin(&buf[..4 + n * 20])
    }

    /// Sweep any number of points by stitching firmware scans of at most `max_points`.
    pub fn sweep(&mut self, start: u64, stop: u64, points: usize, raw: bool) -> Result<Sweep> {
        self.sweep_with_progress(start, stop, points, raw, &mut |_, _| {})
    }

    /// Like `sweep`, calling `progress(done, total)` before each firmware scan and once at the end.
    pub fn sweep_with_progress(&mut self, start: u64, stop: u64, points: usize, raw: bool, progress: &mut dyn FnMut(usize, usize)) -> Result<Sweep> {
        let points = points.max(2);
        let freqs = linear_freqs(start as f64, stop as f64, points);
        let max = self.info.max_points.max(2);
        let segments = points.div_ceil(max);
        let mut out = Sweep::default();
        let mut i = 0;
        for s in 0..segments {
            // spread points evenly so no segment is left with a single point
            let k = (points - i) / (segments - s);
            progress(s, segments);
            let seg = self.scan(freqs[i] as u64, freqs[i + k - 1] as u64, k, raw)?;
            out.freq.extend(seg.freq);
            out.s11.extend(seg.s11);
            out.s21.extend(seg.s21);
            i += k;
        }
        progress(segments, segments);
        Ok(out)
    }

    /// LCD screenshot as RGBA8.
    pub fn capture(&mut self) -> Result<(usize, usize, Vec<u8>)> {
        let (w, h) = (self.info.lcd_width, self.info.lcd_height);
        let mut buf = self.send("capture")?;
        let need = w * h * 2 + PROMPT.len();
        self.read_until(&mut buf, |b| b.len() >= need && b.ends_with(PROMPT), Duration::from_secs(10))?;
        let rgba = buf[..w * h * 2]
            .chunks_exact(2)
            .flat_map(|p| {
                let v = u16::from_be_bytes([p[0], p[1]]); // RGB565, big endian on the wire
                let (r, g, b) = ((v >> 11) & 31, (v >> 5) & 63, v & 31);
                [(r << 3 | r >> 2) as u8, (g << 2 | g >> 4) as u8, (b << 3 | b >> 2) as u8, 255]
            })
            .collect();
        Ok((w, h, rgba))
    }

    pub fn vbat_mv(&mut self) -> Result<u32> {
        let r = self.command("vbat")?;
        r.split_whitespace().next().and_then(|v| v.parse().ok()).ok_or(format!("Unexpected vbat reply: {r}"))
    }

    /// IF bandwidth in Hz; the firmware picks the nearest it supports and reports it.
    pub fn set_bandwidth_hz(&mut self, hz: u32) -> Result<u32> {
        let r = self.command(&format!("bandwidth {hz} Hz"))?;
        parse_bandwidth(&r).ok_or(format!("Unexpected bandwidth reply: {r}"))
    }

    pub fn bandwidth_hz(&mut self) -> Result<u32> {
        let r = self.command("bandwidth")?;
        parse_bandwidth(&r).ok_or(format!("Unexpected bandwidth reply: {r}"))
    }

    /// 0..=3 is 2/4/6/8 mA Si5351 drive, 255 is automatic.
    pub fn set_power(&mut self, level: u8) -> Result<()> {
        if level > 3 && level != 255 {
            return Err("Power must be 0-3 or 255 (auto)".into());
        }
        self.command(&format!("power {level}")).map(|_| ())
    }

    pub fn power(&mut self) -> Result<u8> {
        let r = self.command("power")?;
        r.lines()
            .find_map(|l| l.strip_prefix("power:"))
            .and_then(|v| v.trim().parse().ok())
            .ok_or(format!("Unexpected power reply: {r}"))
    }
}

pub fn parse_scan_bin(b: &[u8]) -> Result<Sweep> {
    if b.len() < 4 {
        return Err("Short scan reply".into());
    }
    let n = u16::from_le_bytes([b[2], b[3]]) as usize;
    if b.len() < 4 + n * 20 {
        return Err("Truncated scan reply".into());
    }
    let f32_at = |o: usize| f32::from_le_bytes(b[o..o + 4].try_into().unwrap()) as f64;
    let mut s = Sweep::default();
    for i in 0..n {
        let o = 4 + i * 20;
        s.freq.push(u32::from_le_bytes(b[o..o + 4].try_into().unwrap()) as f64);
        s.s11.push(C::new(f32_at(o + 4), f32_at(o + 8)));
        s.s21.push(C::new(f32_at(o + 12), f32_at(o + 16)));
    }
    Ok(s)
}

fn parse_bandwidth(r: &str) -> Option<u32> {
    // "bandwidth 3 (1000Hz)"
    let inner = r.split_once('(')?.1.split_once("Hz")?.0;
    inner.trim().parse().ok()
}

fn field<'a>(s: &'a str, key: &str) -> Option<&'a str> {
    let rest = &s[s.find(key)? + key.len()..];
    let end = rest.find([',', ']', ' ', '\r', '\n']).unwrap_or(rest.len());
    Some(&rest[..end])
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

pub fn encode_png(w: usize, h: usize, rgba: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, w as u32, h as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut wr = enc.write_header().map_err(|e| e.to_string())?;
    wr.write_image_data(rgba).map_err(|e| e.to_string())?;
    drop(wr);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_binary_scan() {
        // Captured from a NanoVNA-H, fw 1.2.44: `scan 1000000 30000000 5 135`, port 1 open.
        let raw = include_bytes!("../tests/fixtures/scan_bin_5pt.raw");
        let echo = b"scan 1000000 30000000 5 135\r\n";
        let body = &raw[echo.len()..raw.len() - PROMPT.len()];
        let s = parse_scan_bin(body).unwrap();
        assert_eq!(s.freq, vec![1e6, 8.25e6, 15.5e6, 22.75e6, 30e6]);
        assert!((s.s11[0].norm() - 1.0).abs() < 0.01, "open port reflects ~1");
        assert!(s.s21[0].norm() < 0.01, "nothing on port 2");
    }

    #[test]
    fn parses_info_fields() {
        let info = "Version: 1.2.44 [p:101, IF:12k, ADC:192k, Lcd:320x240]";
        assert_eq!(field(info, "p:"), Some("101"));
        assert_eq!(field(info, "Lcd:"), Some("320x240"));
        assert_eq!(parse_bandwidth("bandwidth 39 (100Hz)"), Some(100));
    }
}
