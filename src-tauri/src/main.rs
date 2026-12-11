#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod engine;

use engine::{CalSummary, DeviceSettings, Engine, Status, SweepConfig};
use std::sync::Arc;
use tauri::{ipc::Response, Manager, State};
use vna_core::cal::{CalKit, Standard};
use vna_core::device::PortInfo;
use vna_core::{analysis, tdr, touchstone, Sweep};

type E<'a> = State<'a, Arc<Engine>>;
type R<T> = Result<T, String>;

// Commands that wait for the device lock (held for a whole sweep) must be async so the UI thread never blocks.

#[tauri::command]
fn list_ports() -> Vec<PortInfo> {
    vna_core::device::list_ports()
}
#[tauri::command(async)]
fn connect(e: E, port: Option<String>) -> R<Status> {
    e.connect(port)
}
#[tauri::command(async)]
fn disconnect(e: E) -> Status {
    e.disconnect()
}
#[tauri::command]
fn status(e: E) -> Status {
    e.status()
}
#[tauri::command]
fn set_running(e: E, running: bool) -> Status {
    e.set_running(running)
}
#[tauri::command]
fn set_config(e: E, config: SweepConfig) -> R<Status> {
    e.set_config(config)
}
#[tauri::command(async)]
fn single_sweep(e: E) -> R<()> {
    e.measure().map(|_| ())
}
#[tauri::command(async)]
fn device_settings(e: E) -> R<DeviceSettings> {
    e.settings()
}
#[tauri::command(async)]
fn set_power(e: E, level: u8) -> R<DeviceSettings> {
    e.set_power(level)
}
#[tauri::command(async)]
fn set_bandwidth(e: E, hz: u32) -> R<DeviceSettings> {
    e.set_bandwidth(hz)
}
#[tauri::command(async)]
fn device_command(e: E, line: String) -> R<String> {
    e.command(&line)
}
#[tauri::command(async)]
fn capture(e: E) -> R<Response> {
    e.capture_png().map(Response::new)
}
#[tauri::command(async)]
fn cal_measure(e: E, standard: Standard) -> R<Status> {
    e.cal_measure(standard)
}
#[tauri::command]
fn cal_reset(e: E) -> Status {
    e.cal_reset_measurements()
}
#[tauri::command]
fn cal_compute(e: E, kit: CalKit, name: String) -> R<Status> {
    e.cal_compute(kit, name)
}
#[tauri::command]
fn cal_list(e: E) -> Vec<CalSummary> {
    e.cal_list()
}
#[tauri::command]
fn cal_load(e: E, name: String) -> R<Status> {
    e.cal_load(&name)
}
#[tauri::command]
fn cal_delete(e: E, name: String) -> R<Status> {
    e.cal_delete(&name)
}
#[tauri::command(async)]
fn device_cal(e: E, step: String, slot: Option<u8>) -> R<String> {
    e.device_cal(&step, slot)
}
#[tauri::command]
fn analyze(sweep: Sweep) -> Option<analysis::Analysis> {
    analysis::analyze(&sweep)
}
#[tauri::command]
fn time_domain(sweep: Sweep, vf: f64, window: f64) -> Option<tdr::Tdr> {
    tdr::tdr(&sweep, vf, window)
}
#[tauri::command]
fn export_file(path: String, format: String, sweep: Sweep) -> R<()> {
    let text = match format.as_str() {
        "s1p" => touchstone::write(&sweep, 1),
        "s2p" => touchstone::write(&sweep, 2),
        "csv" => touchstone::write_csv(&sweep),
        "json" => serde_json::to_string_pretty(&sweep).unwrap(),
        f => return Err(format!("Unknown format {f}")),
    };
    std::fs::write(&path, text).map_err(|x| format!("{path}: {x}"))
}
#[tauri::command]
fn save_png(path: String, data: Vec<u8>) -> R<()> {
    std::fs::write(&path, data).map_err(|x| format!("{path}: {x}"))
}
#[tauri::command]
fn import_touchstone(path: String) -> R<Sweep> {
    let text = std::fs::read_to_string(&path).map_err(|x| format!("{path}: {x}"))?;
    touchstone::parse(&text)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?.join("calibrations");
            let engine = Engine::new(dir, format!("http://127.0.0.1:{}/api", api::PORT));
            engine.attach(app.handle().clone());
            let api_engine = engine.clone();
            std::thread::Builder::new().name("api".into()).spawn(move || api::serve(api_engine))?;
            app.manage(engine);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_ports, connect, disconnect, status, set_running, set_config, single_sweep,
            device_settings, set_power, set_bandwidth, device_command, capture,
            cal_measure, cal_reset, cal_compute, cal_list, cal_load, cal_delete, device_cal,
            analyze, time_domain, export_file, save_png, import_touchstone
        ])
        .run(tauri::generate_context!())
        .expect("error while running NanoVNA Studio");
}
