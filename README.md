# NanoVNA Studio

A fast, modern desktop app for the **NanoVNA-H** (DiSlord firmware 1.2.x), written in Rust with a React UI on Tauri 2.
Includes a headless CLI and a local JSON API, so scripts and AI agents can measure and analyze too.

## Features

- **Sweeps of any size**: up to 10 001 points, stitched from 101-point firmware scans. Start/stop or center/span, band presets, averaging, IF bandwidth (10 Hz to 4 kHz) and output power.
- **Charts**: log magnitude, phase, group delay, linear magnitude, real/imaginary, SWR, R, X, |Z|, series L, series C, Q, Smith chart, polar plot and TDR. Layouts with 1, 2, 3 or 4 panels; S11 and S21 can be toggled on each panel.
- **Markers**: up to 8. Click a chart to place one, drag it to move it, or type a frequency. Search finds the minimum SWR, minimum S11, maximum S21 or the S21 notch. The table shows SWR, Z, |Z|, the equivalent L or C, Q, and S21 magnitude and phase.
- **Zoom by dragging** across a frequency chart. The sweep re-centres on that range, and **Back** returns to the previous one.
- **Calibration**
  - *App calibration*: open, short and load, plus optional isolation and thru. It uses a 3-term error model computed from raw scans, with an optional calibration-kit model (open C0, short L0, offset delays, load R). It corrects any sweep inside its range at any number of points. Calibrations are saved and can be reloaded.
  - *NanoVNA memory*: guided calibration stored in the device itself, saved to or recalled from slots 0 to 4.
  - Port extension (electrical delay).
- **Analysis**: best match, the bands where SWR is at most 2 or 1.5, resonances (series and parallel, where X = 0), and the S21 peak, −3 dB passband, centre frequency and Q.
- **Time domain (TDR)**: low-pass impulse and step impedance against distance, with velocity factor and window settings.
- **Memory trace**: store a sweep or import a `.s1p`/`.s2p` file and overlay it on any chart.
- **Export**: Touchstone `.s1p`/`.s2p`, CSV with derived values, or JSON.
- **Device screen**: live LCD capture, saved as PNG.
- **Firmware console** with command history.
- Keyboard: `Space` runs or pauses, `S` takes a single sweep, `M` adds a marker.

## Build and run

Requirements: Rust 1.80+, Node 20+, and the Tauri system libraries.

```sh
# Fedora
sudo dnf install webkit2gtk4.1-devel libsoup3-devel
# Debian / Ubuntu
sudo apt install libwebkit2gtk-4.1-dev libsoup-3.0-dev libudev-dev build-essential

npm install
npm run tauri dev        # development
npm run tauri build      # release bundles (AppImage, deb, rpm) in target/release/bundle
```

On Linux your user needs serial access: `sudo usermod -aG dialout $USER`, then log in again.

## CLI (headless)

```sh
cargo build --release -p vna-cli      # binary: target/release/nanovna
nanovna info
nanovna sweep   --start 1M --stop 30M --points 401 --format s1p -o antenna.s1p
nanovna analyze --start 140M --stop 150M --points 201
nanovna tdr     --start 1.5M --stop 1.5G --points 1000 --vf 0.66
nanovna capture -o screen.png
nanovna cmd "bandwidth 100 Hz"
nanovna convert saved.s2p                 # analyze a file, no device needed
nanovna sweep --cal ~/.local/share/dev.nanovna.studio/calibrations/bench.json   # apply an app calibration
```

Output is JSON unless `--format` is given. Complex values are `[re, im]`, frequencies are in Hz.

## Agent API

While the app is open it owns the serial port and serves a JSON API on **http://127.0.0.1:4317/api** (localhost only).

| Method | Path | What |
|---|---|---|
| GET | `/api` | endpoint list |
| GET | `/api/status` | connection, device, sweep config, calibration |
| POST | `/api/connect` | `{}` or `{"port": "/dev/ttyACM0"}`; `/api/disconnect` releases the port |
| GET | `/api/sweep` | latest sweep: `freq[]`, `s11[]`, `s21[]` |
| POST | `/api/sweep` | measure now, optionally with new settings `{start, stop, points, averaging, port_ext_ps, correction}` |
| GET | `/api/points` | per-point table: `s11_db, swr, r_ohm, x_ohm, l_or_c, s21_db, s21_phase_deg` |
| GET | `/api/analysis` | summary: best match, SWR bands, resonances, S21 passband and Q |
| GET | `/api/tdr?vf=0.66&window=6` | time domain |
| GET | `/api/export?format=s1p\|s2p\|csv` | file contents |
| GET | `/api/capture` | LCD as PNG |
| GET | `/api/device` | power, IF bandwidth, battery |
| POST | `/api/config` | change sweep settings (the UI follows) |
| POST | `/api/run` | `{"running": false}` |
| POST | `/api/command` | `{"cmd": "power 2"}` raw firmware command |

```sh
curl -s -X POST localhost:4317/api/sweep -H 'Content-Type: application/json' \
     -d '{"start":140000000,"stop":150000000,"points":201}' > /dev/null
curl -s localhost:4317/api/analysis
```

POST bodies must be `application/json`. That stops web pages from driving the device, and requests with a foreign `Host` header are refused.

## Layout

```
crates/vna-core   protocol, segmented sweeps, calibration, analysis, TDR, Touchstone (unit-tested)
crates/vna-cli    `nanovna` headless CLI
src-tauri         desktop backend: sweep engine thread, Tauri commands, HTTP API
src               React UI (uPlot rectangular charts, canvas Smith/polar)
```

Run the core tests with `cargo test -p vna-core`.

## Protocol notes (NanoVNA-H, firmware 1.2.44)

- Shell over USB CDC at 115200 baud. Every command is echoed back, and every reply ends with the `ch> ` prompt.
- `scan start stop points mask`: mask bits are 1 frequency, 2 S11, 4 S21, 8 skip the device's calibration, 0x80 binary output. The binary reply is a `u16` mask and a `u16` point count, then per point a `u32` frequency and four `f32` values (S11 re/im, S21 re/im), all little-endian. At most 101 points per scan.
- `scan` also changes the device's own sweep range.
- `bandwidth N Hz` picks the nearest supported IF bandwidth, which is 4000 / (n + 1) Hz.
- `capture` returns 320×240 RGB565 pixels, big-endian.
