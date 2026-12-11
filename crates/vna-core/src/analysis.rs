//! Derived quantities and a measurement summary that agents and the UI share.

use crate::{Sweep, C, Z0};
use serde::Serialize;
use std::f64::consts::PI;

pub fn db(g: C) -> f64 {
    20.0 * g.norm().max(1e-12).log10()
}
pub fn swr(g: C) -> f64 {
    let m = g.norm().min(0.999_999);
    (1.0 + m) / (1.0 - m)
}
pub fn impedance(g: C) -> C {
    let one = C::new(1.0, 0.0);
    Z0 * (one + g) / (one - g)
}

#[derive(Debug, Clone, Serialize)]
pub struct Point {
    pub freq_hz: f64,
    pub s11_db: f64,
    pub swr: f64,
    pub r_ohm: f64,
    pub x_ohm: f64,
    /// Equivalent series L (H) when X > 0, or C (F) when X < 0.
    pub l_or_c: f64,
    pub s21_db: f64,
    pub s21_phase_deg: f64,
}

pub fn point(s: &Sweep, i: usize) -> Point {
    let f = s.freq[i];
    let z = impedance(s.s11[i]);
    let w = 2.0 * PI * f;
    Point {
        freq_hz: f,
        s11_db: db(s.s11[i]),
        swr: swr(s.s11[i]),
        r_ohm: z.re,
        x_ohm: z.im,
        l_or_c: if z.im >= 0.0 { z.im / w } else { -1.0 / (w * z.im) },
        s21_db: db(s.s21[i]),
        s21_phase_deg: s.s21[i].arg().to_degrees(),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Band {
    pub start_hz: f64,
    pub stop_hz: f64,
    pub width_hz: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Resonance {
    pub freq_hz: f64,
    /// "series" (X rises through zero, |Z| minimum) or "parallel" (X falls through zero, |Z| maximum).
    pub kind: &'static str,
    pub r_ohm: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct S11Summary {
    pub best_match: Point,
    /// Spans where SWR <= 2 (return loss >= 9.5 dB).
    pub swr_below_2: Vec<Band>,
    pub swr_below_1_5: Vec<Band>,
    pub resonances: Vec<Resonance>,
}

#[derive(Debug, Clone, Serialize)]
pub struct S21Summary {
    pub max: Point,
    pub min: Point,
    /// Contiguous span around the maximum within 3 dB of it; None when S21 never rises above -40 dB.
    pub passband_3db: Option<Band>,
    pub center_hz: Option<f64>,
    pub q: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Analysis {
    pub points: usize,
    pub start_hz: f64,
    pub stop_hz: f64,
    pub s11: S11Summary,
    pub s21: S21Summary,
}

pub fn analyze(s: &Sweep) -> Option<Analysis> {
    if s.len() < 2 {
        return None;
    }
    let n = s.len();
    let by = |key: &dyn Fn(usize) -> f64| (0..n).min_by(|&a, &b| key(a).total_cmp(&key(b))).unwrap();
    let best = by(&|i| swr(s.s11[i]));
    let s21db: Vec<f64> = s.s21.iter().map(|&g| db(g)).collect();
    let imax = by(&|i| -s21db[i]);
    let imin = by(&|i| s21db[i]);

    // -3 dB passband: walk out from the peak
    let thr = s21db[imax] - 3.0;
    let (mut lo, mut hi) = (imax, imax);
    while lo > 0 && s21db[lo - 1] >= thr {
        lo -= 1;
    }
    while hi + 1 < n && s21db[hi + 1] >= thr {
        hi += 1;
    }
    let edge = |a: usize, b: usize| cross(s.freq[a], s21db[a] - thr, s.freq[b], s21db[b] - thr);
    // a "passband" in the noise floor (nothing on port 2) would mislead
    let passband = (lo > 0 && hi + 1 < n && s21db[imax] > -40.0).then(|| {
        let (f1, f2) = (edge(lo - 1, lo), edge(hi, hi + 1));
        Band { start_hz: f1, stop_hz: f2, width_hz: f2 - f1 }
    });
    let center = passband.as_ref().map(|b| (b.start_hz * b.stop_hz).sqrt());

    let x: Vec<f64> = s.s11.iter().map(|&g| impedance(g).im).collect();
    let resonances = (1..n)
        .filter(|&i| (x[i - 1] < 0.0) != (x[i] < 0.0) && s.s11[i].norm() < 0.98)
        .take(32)
        .map(|i| Resonance {
            freq_hz: cross(s.freq[i - 1], x[i - 1], s.freq[i], x[i]),
            kind: if x[i] > x[i - 1] { "series" } else { "parallel" },
            r_ohm: impedance(s.s11[i]).re,
        })
        .collect();

    Some(Analysis {
        points: n,
        start_hz: s.freq[0],
        stop_hz: s.freq[n - 1],
        s11: S11Summary {
            best_match: point(s, best),
            swr_below_2: bands(s, |i| swr(s.s11[i]) <= 2.0),
            swr_below_1_5: bands(s, |i| swr(s.s11[i]) <= 1.5),
            resonances,
        },
        s21: S21Summary {
            max: point(s, imax),
            min: point(s, imin),
            q: passband.as_ref().zip(center).map(|(b, c)| c / b.width_hz),
            passband_3db: passband,
            center_hz: center,
        },
    })
}

/// Zero crossing between (f1, y1) and (f2, y2).
fn cross(f1: f64, y1: f64, f2: f64, y2: f64) -> f64 {
    if y1 == y2 {
        f1
    } else {
        f1 + (f2 - f1) * y1 / (y1 - y2)
    }
}

fn bands(s: &Sweep, ok: impl Fn(usize) -> bool) -> Vec<Band> {
    let mut out = Vec::new();
    let mut start = None;
    for i in 0..=s.len() {
        match (start, i < s.len() && ok(i)) {
            (None, true) => start = Some(i),
            (Some(a), false) => {
                let (f1, f2) = (s.freq[a], s.freq[i - 1]);
                out.push(Band { start_hz: f1, stop_hz: f2, width_hz: f2 - f1 });
                start = None;
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn series_rlc_resonance_and_match() {
        // 50 ohm series RLC resonant at 10 MHz
        let (l, f0) = (1e-6, 10e6);
        let c = 1.0 / ((2.0 * PI * f0).powi(2) * l);
        let freq = crate::linear_freqs(5e6, 15e6, 201);
        let s11 = freq
            .iter()
            .map(|&f| {
                let w = 2.0 * PI * f;
                let z = C::new(50.0, w * l - 1.0 / (w * c));
                (z - Z0) / (z + Z0)
            })
            .collect();
        let s = Sweep { s21: vec![C::new(0.0, 0.0); 201], freq, s11 };
        let a = analyze(&s).unwrap();
        assert!((a.s11.best_match.freq_hz - 10e6).abs() < 60e3);
        assert!(a.s11.best_match.swr < 1.01);
        assert_eq!(a.s11.resonances.len(), 1);
        assert_eq!(a.s11.resonances[0].kind, "series");
        assert!((a.s11.resonances[0].freq_hz - 10e6).abs() < 1e3);
        let b = &a.s11.swr_below_2[0];
        assert!(b.start_hz < 10e6 && b.stop_hz > 10e6);
    }
}
