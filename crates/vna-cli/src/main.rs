//! Headless NanoVNA control for scripts and AI agents. Output is JSON unless a file format is chosen.

use std::process::exit;
use vna_core::{analysis, cal::Calibration, device::Device, tdr, touchstone, Sweep};

const USAGE: &str = "nanovna - headless NanoVNA-H control (JSON output)

USAGE:
  nanovna ports
  nanovna info
  nanovna sweep    [SWEEP] [--format json|csv|s1p|s2p] [-o FILE]
  nanovna analyze  [SWEEP]             summary: best match, SWR bands, resonances, S21 passband
  nanovna tdr      [SWEEP] [--vf 0.66] [--window 6]
  nanovna capture  -o screen.png       device LCD screenshot
  nanovna cmd      \"<shell command>\"   raw firmware command, e.g. \"power 2\"
  nanovna convert  IN.s1p|IN.s2p [--format ...] [-o FILE]   analyze or convert a saved file (no device)

SWEEP:
  --start 1M --stop 30M --points 201   (suffixes k M G; default 50k..900M, 101 points)
  --raw                                uncorrected data
  --cal FILE.json                      apply a NanoVNA Studio calibration (implies --raw)
  --port /dev/ttyACM0                  default: first NanoVNA found

While NanoVNA Studio is open it owns the serial port; use its HTTP API instead:
  curl http://127.0.0.1:4317/api";

struct Args {
    rest: Vec<String>,
}

impl Args {
    fn opt(&mut self, name: &str) -> Option<String> {
        let i = self.rest.iter().position(|a| a == name)?;
        self.rest.remove(i);
        if i < self.rest.len() {
            Some(self.rest.remove(i))
        } else {
            die(&format!("{name} needs a value"))
        }
    }
    fn flag(&mut self, name: &str) -> bool {
        self.rest.iter().position(|a| a == name).map(|i| self.rest.remove(i)).is_some()
    }
}

fn die(msg: &str) -> ! {
    eprintln!("error: {msg}");
    exit(1)
}

fn parse_freq(s: &str) -> u64 {
    let s = s.trim().to_lowercase();
    let s = s.trim_end_matches("hz");
    let (num, mul) = match s.chars().last() {
        Some('k') => (&s[..s.len() - 1], 1e3),
        Some('m') => (&s[..s.len() - 1], 1e6),
        Some('g') => (&s[..s.len() - 1], 1e9),
        _ => (s, 1.0),
    };
    let v: f64 = num.parse().unwrap_or_else(|_| die(&format!("bad frequency '{s}'")));
    (v * mul).round() as u64
}

fn open(a: &mut Args) -> Device {
    let port = a.opt("--port");
    Device::open(port.as_deref()).unwrap_or_else(|e| {
        die(&format!("{e}\nIf NanoVNA Studio is running it holds the port: use http://127.0.0.1:4317/api"))
    })
}

fn sweep(a: &mut Args) -> Sweep {
    let start = a.opt("--start").map(|s| parse_freq(&s)).unwrap_or(50_000);
    let stop = a.opt("--stop").map(|s| parse_freq(&s)).unwrap_or(900_000_000);
    let points: usize = a.opt("--points").map(|p| p.parse().unwrap_or_else(|_| die("bad --points"))).unwrap_or(101);
    if start >= stop || !(2..=10_001).contains(&points) {
        die("need start < stop and 2..=10001 points");
    }
    let cal: Option<Calibration> = a.opt("--cal").map(|p| {
        let text = std::fs::read_to_string(&p).unwrap_or_else(|e| die(&format!("{p}: {e}")));
        serde_json::from_str(&text).unwrap_or_else(|e| die(&format!("{p}: not a calibration file: {e}")))
    });
    let raw = a.flag("--raw") || cal.is_some();
    let mut dev = open(a);
    let s = dev.sweep(start, stop, points, raw).unwrap_or_else(|e| die(&e));
    match cal {
        Some(c) => c.apply(&s).unwrap_or_else(|e| die(&e)),
        None => s,
    }
}

fn emit(a: &mut Args, s: &Sweep) {
    let format = a.opt("--format").unwrap_or_else(|| "json".into());
    let text = match format.as_str() {
        "json" => serde_json::to_string(s).unwrap(),
        "csv" => touchstone::write_csv(s),
        "s1p" => touchstone::write(s, 1),
        "s2p" => touchstone::write(s, 2),
        f => die(&format!("unknown format '{f}'")),
    };
    output(a, text.as_bytes());
}

fn output(a: &mut Args, bytes: &[u8]) {
    match a.opt("-o") {
        Some(p) => std::fs::write(&p, bytes).unwrap_or_else(|e| die(&format!("{p}: {e}"))),
        None => println!("{}", String::from_utf8_lossy(bytes)),
    }
}

fn json<T: serde::Serialize>(v: &T) {
    println!("{}", serde_json::to_string_pretty(v).unwrap());
}

fn main() {
    let mut all: Vec<String> = std::env::args().skip(1).collect();
    if all.is_empty() || all.iter().any(|a| a == "-h" || a == "--help") {
        println!("{USAGE}");
        return;
    }
    let cmd = all.remove(0);
    let mut a = Args { rest: all };
    match cmd.as_str() {
        "ports" => json(&vna_core::device::list_ports()),
        "info" => {
            let mut d = open(&mut a);
            let vbat = d.vbat_mv().ok();
            let bw = d.bandwidth_hz().ok();
            let power = d.power().ok();
            json(&serde_json::json!({ "device": d.info, "battery_mv": vbat, "if_bandwidth_hz": bw, "power": power }));
        }
        "sweep" => {
            let s = sweep(&mut a);
            emit(&mut a, &s);
        }
        "analyze" => json(&analysis::analyze(&sweep(&mut a))),
        "tdr" => {
            let vf = a.opt("--vf").map(|v| v.parse().unwrap_or_else(|_| die("bad --vf"))).unwrap_or(0.66);
            let w = a.opt("--window").map(|v| v.parse().unwrap_or_else(|_| die("bad --window"))).unwrap_or(6.0);
            json(&tdr::tdr(&sweep(&mut a), vf, w));
        }
        "capture" => {
            let (w, h, rgba) = open(&mut a).capture().unwrap_or_else(|e| die(&e));
            let png = vna_core::device::encode_png(w, h, &rgba).unwrap_or_else(|e| die(&e));
            if !a.rest.contains(&"-o".to_string()) {
                die("capture needs -o FILE.png");
            }
            output(&mut a, &png);
        }
        "cmd" => {
            let mut d = open(&mut a);
            let line = a.rest.join(" ");
            println!("{}", d.command(&line).unwrap_or_else(|e| die(&e)));
        }
        "convert" => {
            let path = if a.rest.is_empty() { die("convert needs a file") } else { a.rest.remove(0) };
            let text = std::fs::read_to_string(&path).unwrap_or_else(|e| die(&format!("{path}: {e}")));
            let s = touchstone::parse(&text).unwrap_or_else(|e| die(&e));
            if a.rest.iter().any(|x| x == "--format") {
                emit(&mut a, &s);
            } else {
                json(&analysis::analyze(&s));
            }
        }
        other => die(&format!("unknown command '{other}'\n\n{USAGE}")),
    }
}
