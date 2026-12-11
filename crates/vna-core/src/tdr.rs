//! Low-pass time-domain reflectometry from S11.
//!
//! shortcut: treats sample k as frequency (k+1)*df and the first sample's real part as DC,
//! which is exact only when start == step (e.g. 1.5 MHz to 1.5 GHz at 1000 points).
//! Upgrade to an extrapolated harmonic grid if absolute impedance accuracy matters.

use crate::{Sweep, C, Z0};
use rustfft::FftPlanner;
use serde::Serialize;


const C0: f64 = 299_792_458.0;

#[derive(Debug, Clone, Serialize)]
pub struct Tdr {
    pub time_ns: Vec<f64>,
    pub distance_m: Vec<f64>,
    /// Impulse response (reflection per sample).
    pub impulse: Vec<f64>,
    /// Step response converted to impedance, ohms.
    pub impedance: Vec<f64>,
    /// Distance of the largest reflection.
    pub peak_m: f64,
}

/// `vf`: cable velocity factor (0.66 for RG-58, 0.82 for foam). `window`: Kaiser-like beta 0..13.
pub fn tdr(s: &Sweep, vf: f64, window: f64) -> Option<Tdr> {
    let n = s.len();
    if n < 8 {
        return None;
    }
    let df = (s.freq[n - 1] - s.freq[0]) / (n - 1) as f64;
    let size = (n * 16).next_power_of_two();
    let mut buf = vec![C::new(0.0, 0.0); size];
    let i0 = bessel_i0(window);
    buf[0] = C::new(s.s11[0].re, 0.0);
    for k in 0..n.min(size / 2 - 1) {
        // right half of a Kaiser window: 1 at DC, tapering to the top frequency
        let x = (k + 1) as f64 / n as f64;
        let w = bessel_i0(window * (1.0 - x * x).max(0.0).sqrt()) / i0;
        buf[k + 1] = s.s11[k] * w;
        buf[size - k - 1] = (s.s11[k] * w).conj();
    }
    FftPlanner::new().plan_fft_inverse(size).process(&mut buf);
    let half = size / 2;
    let dt = 1.0 / (size as f64 * df);
    let impulse: Vec<f64> = buf[..half].iter().map(|c| c.re / size as f64).collect();
    let mut acc = 0.0;
    let impedance = impulse
        .iter()
        .map(|&v| {
            acc += v;
            let g = acc.clamp(-0.999, 0.999);
            Z0 * (1.0 + g) / (1.0 - g)
        })
        .collect();
    let time_ns: Vec<f64> = (0..half).map(|i| i as f64 * dt * 1e9).collect();
    let distance_m: Vec<f64> = time_ns.iter().map(|t| t * 1e-9 * C0 * vf / 2.0).collect();
    let peak = (1..half).max_by(|&a, &b| impulse[a].abs().total_cmp(&impulse[b].abs())).unwrap_or(0);
    Some(Tdr { peak_m: distance_m[peak], time_ns, distance_m, impulse, impedance })
}

fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term, q) = (1.0, 1.0, x * x / 4.0);
    for k in 1..50 {
        term *= q / (k * k) as f64;
        sum += term;
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

    #[test]
    fn finds_open_at_end_of_cable() {
        // lossless 3 m cable (vf 0.66) ending in an open: S11 = exp(-j 2 w L / v)
        let (len, vf) = (3.0, 0.66);
        let freq = crate::linear_freqs(1.5e6, 1.5e9, 1000);
        let s11 = freq.iter().map(|&f| C::from_polar(1.0, -2.0 * 2.0 * PI * f * len / (C0 * vf))).collect();
        let s = Sweep { s21: vec![C::new(0.0, 0.0); 1000], freq, s11 };
        let t = tdr(&s, vf, 6.0).unwrap();
        assert!((t.peak_m - len).abs() < 0.1, "peak at {} m", t.peak_m);
        // before the open the line looks like 50 ohm, after it like an open
        let at = |m: f64| t.impedance[t.distance_m.iter().position(|&d| d >= m).unwrap()];
        assert!((at(1.5) - 50.0).abs() < 5.0, "{}", at(1.5));
        assert!(at(4.0) > 500.0, "{}", at(4.0));
    }
}
