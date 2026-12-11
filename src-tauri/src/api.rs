//! Local HTTP API so agents and scripts can drive the analyzer while the app is open.
//! Bound to 127.0.0.1 only. POSTs require `Content-Type: application/json`, which a web
//! page cannot send cross-origin without a CORS preflight (never answered), and the Host
//! header is checked against DNS rebinding.

use crate::engine::{Engine, SweepConfig};
use serde_json::{json, Value};
use std::io::Read;
use std::sync::Arc;
use tiny_http::{Header, Method, Request, Response, Server};
use vna_core::{analysis, tdr, touchstone};

pub const PORT: u16 = 4317;

const HELP: &str = r#"{
  "name": "NanoVNA Studio API",
  "endpoints": {
    "GET  /api/status": "connection, device info, sweep config, calibration",
    "POST /api/connect": "{} or {\"port\": \"/dev/ttyACM0\"} connect and start sweeping; POST /api/disconnect to release",
    "GET  /api/sweep": "latest sweep: freq[] in Hz, s11[] and s21[] as [re, im]",
    "POST /api/sweep": "measure now; optional body {start, stop, points, averaging, port_ext_ps, correction: app|device|raw}",
    "GET  /api/points": "per-point table: s11_db, swr, r_ohm, x_ohm, l_or_c, s21_db, s21_phase_deg",
    "GET  /api/analysis": "best match, SWR<2 and <1.5 bands, resonances, S21 max/min and -3 dB passband",
    "GET  /api/tdr?vf=0.66&window=6": "time-domain reflectometry (distance, impedance)",
    "GET  /api/export?format=s1p|s2p|csv": "latest sweep as a file",
    "GET  /api/capture": "device LCD screenshot (PNG)",
    "GET  /api/device": "power level, IF bandwidth, battery",
    "POST /api/config": "change sweep settings (same fields as POST /api/sweep), applies to the UI too",
    "POST /api/run": "{\"running\": true|false} continuous sweeping on/off",
    "POST /api/command": "{\"cmd\": \"power 2\"} raw firmware shell command"
  }
}"#;

pub fn serve(engine: Arc<Engine>) {
    let server = match Server::http(("127.0.0.1", PORT)) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("API disabled: cannot bind 127.0.0.1:{PORT}: {e}");
            return;
        }
    };
    for req in server.incoming_requests() {
        let e = engine.clone();
        std::thread::spawn(move || handle(&e, req));
    }
}

fn header<'a>(req: &'a Request, name: &'static str) -> Option<&'a str> {
    req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str())
}

fn handle(e: &Engine, mut req: Request) {
    let host_ok = header(&req, "Host").is_some_and(|h| h == format!("127.0.0.1:{PORT}") || h == format!("localhost:{PORT}"));
    let json_ok = *req.method() != Method::Post || header(&req, "Content-Type").is_some_and(|c| c.starts_with("application/json"));
    let resp = if !host_ok {
        err(403, "Bad Host header")
    } else if !json_ok {
        err(415, "POST bodies must be application/json")
    } else {
        let mut body = String::new();
        // GETs carry no body; reading one would block until the client closes the connection
        if *req.method() == Method::Post {
            let _ = req.as_reader().take(1 << 20).read_to_string(&mut body);
        }
        route(e, req.method(), req.url(), &body)
    };
    let _ = req.respond(resp);
}

type Resp = Response<std::io::Cursor<Vec<u8>>>;

fn reply(code: u16, ctype: &str, body: Vec<u8>) -> Resp {
    Response::from_data(body).with_status_code(code).with_header(Header::from_bytes("Content-Type", ctype).unwrap())
}
fn ok(v: impl serde::Serialize) -> Resp {
    reply(200, "application/json", serde_json::to_vec_pretty(&v).unwrap())
}
fn err(code: u16, msg: &str) -> Resp {
    reply(code, "application/json", serde_json::to_vec(&json!({ "error": msg })).unwrap())
}
fn res<T: serde::Serialize>(r: Result<T, String>) -> Resp {
    match r {
        Ok(v) => ok(v),
        Err(m) => err(400, &m),
    }
}

fn query<'a>(url: &'a str, key: &str) -> Option<&'a str> {
    url.split_once('?')?.1.split('&').find_map(|kv| kv.strip_prefix(key)?.strip_prefix('='))
}

/// Merge a partial JSON body into the current sweep config.
fn merged_config(e: &Engine, body: &str) -> Result<SweepConfig, String> {
    let mut cur = serde_json::to_value(e.status().config).unwrap();
    if !body.trim().is_empty() {
        let patch: Value = serde_json::from_str(body).map_err(|x| format!("Bad JSON: {x}"))?;
        let Value::Object(p) = patch else { return Err("Body must be a JSON object".into()) };
        for (k, v) in p {
            cur[k] = v;
        }
    }
    serde_json::from_value(cur).map_err(|x| format!("Bad config: {x}"))
}

fn route(e: &Engine, m: &Method, url: &str, body: &str) -> Resp {
    let path = url.split('?').next().unwrap_or("");
    match (m, path) {
        (Method::Get, "/api" | "/api/") => reply(200, "application/json", HELP.into()),
        (Method::Get, "/api/status") => ok(e.status()),
        (Method::Get, "/api/device") => res(e.settings()),
        (Method::Post, "/api/connect") => {
            let port = serde_json::from_str::<Value>(body).ok().and_then(|v| v["port"].as_str().map(String::from));
            res(e.connect(port))
        }
        (Method::Post, "/api/disconnect") => ok(e.disconnect()),
        (Method::Get, "/api/sweep") => res(e.latest_or_measure()),
        (Method::Post, "/api/sweep") => {
            if !body.trim().is_empty() {
                if let Err(x) = merged_config(e, body).and_then(|c| e.set_config(c)) {
                    return err(400, &x);
                }
            }
            res(e.measure())
        }
        (Method::Post, "/api/config") => res(merged_config(e, body).and_then(|c| e.set_config(c))),
        (Method::Post, "/api/run") => match serde_json::from_str::<Value>(body).ok().and_then(|v| v["running"].as_bool()) {
            Some(on) => ok(e.set_running(on)),
            None => err(400, "Body must be {\"running\": true|false}"),
        },
        (Method::Get, "/api/points") => res(e.latest_or_measure().map(|f| (0..f.sweep.len()).map(|i| analysis::point(&f.sweep, i)).collect::<Vec<_>>())),
        (Method::Get, "/api/analysis") => res(e.latest_or_measure().map(|f| analysis::analyze(&f.sweep))),
        (Method::Get, "/api/tdr") => {
            let vf = query(url, "vf").and_then(|v| v.parse().ok()).unwrap_or(0.66);
            let w = query(url, "window").and_then(|v| v.parse().ok()).unwrap_or(6.0);
            res(e.latest_or_measure().map(|f| tdr::tdr(&f.sweep, vf, w)))
        }
        (Method::Get, "/api/export") => match e.latest_or_measure() {
            Ok(f) => match query(url, "format").unwrap_or("s2p") {
                "s1p" => reply(200, "text/plain", touchstone::write(&f.sweep, 1).into()),
                "s2p" => reply(200, "text/plain", touchstone::write(&f.sweep, 2).into()),
                "csv" => reply(200, "text/csv", touchstone::write_csv(&f.sweep).into()),
                _ => err(400, "format must be s1p, s2p or csv"),
            },
            Err(x) => err(400, &x),
        },
        (Method::Get, "/api/capture") => match e.capture_png() {
            Ok(png) => reply(200, "image/png", png),
            Err(x) => err(400, &x),
        },
        (Method::Post, "/api/command") => match serde_json::from_str::<Value>(body).ok().and_then(|v| v["cmd"].as_str().map(String::from)) {
            Some(c) => res(e.command(&c).map(|out| json!({ "output": out }))),
            None => err(400, "Body must be {\"cmd\": \"...\"}"),
        },
        _ => err(404, "Unknown endpoint, see GET /api"),
    }
}
