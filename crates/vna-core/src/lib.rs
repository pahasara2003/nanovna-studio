//! NanoVNA-H toolkit: serial protocol, software calibration, analysis,
//! time-domain transform and Touchstone I/O. Shared by the desktop app and the CLI.

pub mod analysis;
pub mod cal;
pub mod device;
pub mod tdr;
pub mod touchstone;

use num_complex::Complex64;
use serde::{Deserialize, Serialize};

pub type C = Complex64;
pub const Z0: f64 = 50.0;

/// One frequency sweep. Complex values serialize as `[re, im]`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Sweep {
    pub freq: Vec<f64>,
    pub s11: Vec<C>,
    pub s21: Vec<C>,
}

impl Sweep {
    pub fn len(&self) -> usize {
        self.freq.len()
    }
    pub fn is_empty(&self) -> bool {
        self.freq.is_empty()
    }
}

/// Evenly spaced sweep frequencies, the same grid the firmware uses.
pub fn linear_freqs(start: f64, stop: f64, points: usize) -> Vec<f64> {
    if points < 2 {
        return vec![start];
    }
    (0..points)
        .map(|i| (start + (stop - start) * i as f64 / (points - 1) as f64).round())
        .collect()
}

/// Linear interpolation of complex samples `ys` at `xs` onto `x`. `None` outside the range.
pub fn interp(xs: &[f64], ys: &[C], x: f64) -> Option<C> {
    let n = xs.len();
    if n == 0 || x < xs[0] - 0.5 || x > xs[n - 1] + 0.5 {
        return None;
    }
    if n == 1 {
        return Some(ys[0]);
    }
    let i = match xs.binary_search_by(|v| v.partial_cmp(&x).unwrap()) {
        Ok(i) => return Some(ys[i]),
        Err(i) => i.clamp(1, n - 1),
    };
    let t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
    Some(ys[i - 1] + (ys[i] - ys[i - 1]) * t)
}
