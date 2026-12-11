//! Software calibration: 1-port SOL (3-term error model) for S11 and
//! response + isolation for S21, computed from raw (uncorrected) sweeps.

use crate::{interp, Sweep, C, Z0};
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

/// Calibration kit model. Defaults are ideal standards.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CalKit {
    /// Open fringing capacitance, femtofarads.
    pub open_c_ff: f64,
    /// One-way offset delay of the open, picoseconds.
    pub open_delay_ps: f64,
    /// Short inductance, picohenries.
    pub short_l_ph: f64,
    pub short_delay_ps: f64,
    /// Load resistance, ohms.
    pub load_ohm: f64,
    /// One-way delay of the thru adapter, picoseconds.
    pub thru_delay_ps: f64,
}

impl Default for CalKit {
    fn default() -> Self {
        CalKit { open_c_ff: 0.0, open_delay_ps: 0.0, short_l_ph: 0.0, short_delay_ps: 0.0, load_ohm: 50.0, thru_delay_ps: 0.0 }
    }
}

impl CalKit {
    fn gamma(z: C) -> C {
        (z - Z0) / (z + Z0)
    }
    fn delay(f: f64, ps: f64, round_trip: bool) -> C {
        let k = if round_trip { 2.0 } else { 1.0 };
        C::from_polar(1.0, -2.0 * PI * f * ps * 1e-12 * k)
    }
    pub fn open(&self, f: f64) -> C {
        let g = if self.open_c_ff == 0.0 {
            C::new(1.0, 0.0)
        } else {
            Self::gamma(C::new(0.0, -1.0 / (2.0 * PI * f * self.open_c_ff * 1e-15)))
        };
        g * Self::delay(f, self.open_delay_ps, true)
    }
    pub fn short(&self, f: f64) -> C {
        Self::gamma(C::new(0.0, 2.0 * PI * f * self.short_l_ph * 1e-12)) * Self::delay(f, self.short_delay_ps, true)
    }
    pub fn load(&self) -> C {
        Self::gamma(C::new(self.load_ohm, 0.0))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Standard {
    Open,
    Short,
    Load,
    Thru,
    Isolation,
}

/// Raw measurements collected during the calibration wizard.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CalMeasurements {
    pub freq: Vec<f64>,
    pub open: Option<Vec<C>>,
    pub short: Option<Vec<C>>,
    pub load: Option<Vec<C>>,
    pub thru: Option<Vec<C>>,
    pub isolation: Option<Vec<C>>,
}

impl CalMeasurements {
    /// Store one standard. A sweep on a different grid restarts the set.
    pub fn add(&mut self, std: Standard, raw: &Sweep) {
        if self.freq != raw.freq {
            *self = CalMeasurements { freq: raw.freq.clone(), ..Default::default() };
        }
        let (slot, data) = match std {
            Standard::Open => (&mut self.open, &raw.s11),
            Standard::Short => (&mut self.short, &raw.s11),
            Standard::Load => (&mut self.load, &raw.s11),
            Standard::Thru => (&mut self.thru, &raw.s21),
            Standard::Isolation => (&mut self.isolation, &raw.s21),
        };
        *slot = Some(data.clone());
    }

    pub fn done(&self) -> Vec<Standard> {
        [
            (Standard::Open, &self.open),
            (Standard::Short, &self.short),
            (Standard::Load, &self.load),
            (Standard::Thru, &self.thru),
            (Standard::Isolation, &self.isolation),
        ]
        .into_iter()
        .filter(|(_, v)| v.is_some())
        .map(|(s, _)| s)
        .collect()
    }
}

/// Error terms per frequency.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Calibration {
    pub name: String,
    pub created: String,
    pub kit: CalKit,
    pub freq: Vec<f64>,
    /// Directivity, source match, and e00*e11 - e10*e01.
    pub e00: Vec<C>,
    pub e11: Vec<C>,
    pub de: Vec<C>,
    /// S21 isolation and transmission tracking, if thru was measured.
    pub ex: Option<Vec<C>>,
    pub et: Option<Vec<C>>,
}

impl Calibration {
    pub fn compute(m: &CalMeasurements, kit: &CalKit, name: &str, created: &str) -> Result<Calibration, String> {
        let (Some(open), Some(short), Some(load)) = (&m.open, &m.short, &m.load) else {
            return Err("Open, short and load are all required".into());
        };
        let n = m.freq.len();
        let (mut e00, mut e11, mut de) = (Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n));
        for i in 0..n {
            let f = m.freq[i];
            // m = e00 + (g*m)*e11 - g*de, one row per standard; solve by Cramer's rule.
            let rows = [(kit.open(f), open[i]), (kit.short(f), short[i]), (kit.load(), load[i])];
            let a: Vec<[C; 3]> = rows.iter().map(|&(g, mm)| [C::new(1.0, 0.0), g * mm, -g]).collect();
            let b: Vec<C> = rows.iter().map(|r| r.1).collect();
            let det = det3(&a);
            if det.norm() < 1e-12 {
                return Err(format!("Standards are indistinguishable at {:.3} MHz: check connections", f / 1e6));
            }
            let col = |k: usize| {
                let mut ak = a.clone();
                for (r, row) in ak.iter_mut().enumerate() {
                    row[k] = b[r];
                }
                det3(&ak) / det
            };
            e00.push(col(0));
            e11.push(col(1));
            de.push(col(2));
        }
        let zeros = || vec![C::new(0.0, 0.0); n];
        let ex = m.thru.as_ref().map(|_| m.isolation.clone().unwrap_or_else(zeros));
        let et = m.thru.as_ref().map(|thru| {
            let ex = ex.as_ref().unwrap();
            (0..n).map(|i| (thru[i] - ex[i]) / CalKit::delay(m.freq[i], kit.thru_delay_ps, false)).collect()
        });
        Ok(Calibration { name: name.into(), created: created.into(), kit: kit.clone(), freq: m.freq.clone(), e00, e11, de, ex, et })
    }

    /// True when the calibration covers every frequency of the requested sweep.
    pub fn covers(&self, start: f64, stop: f64) -> bool {
        !self.freq.is_empty() && start >= self.freq[0] - 0.5 && stop <= self.freq[self.freq.len() - 1] + 0.5
    }

    /// Correct a raw sweep. Terms are interpolated when the grid differs from the cal grid.
    pub fn apply(&self, raw: &Sweep) -> Result<Sweep, String> {
        let mut out = raw.clone();
        for i in 0..raw.len() {
            let f = raw.freq[i];
            let at = |v: &[C]| interp(&self.freq, v, f).ok_or_else(|| format!("{:.3} MHz is outside the calibration", f / 1e6));
            let (e00, e11, de) = (at(&self.e00)?, at(&self.e11)?, at(&self.de)?);
            let m = raw.s11[i];
            out.s11[i] = (m - e00) / (m * e11 - de);
            if let (Some(ex), Some(et)) = (&self.ex, &self.et) {
                out.s21[i] = (raw.s21[i] - at(ex)?) / at(et)?;
            }
        }
        Ok(out)
    }
}

fn det3(a: &[[C; 3]]) -> C {
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
        + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Simulate a VNA with known error terms, calibrate it, and check a DUT comes back exact.
    #[test]
    fn sol_recovers_dut() {
        let kit = CalKit { open_c_ff: 50.0, short_l_ph: 20.0, open_delay_ps: 30.0, ..Default::default() };
        let freq = crate::linear_freqs(1e6, 900e6, 21);
        let (d, s, r) = (C::new(0.05, -0.02), C::new(0.1, 0.07), C::new(0.6, -0.3)); // e00, e11, e10e01
        let measure = |g: C| d + r * g / (C::new(1.0, 0.0) - s * g);
        let sweep_of = |f: &dyn Fn(f64) -> C| Sweep {
            freq: freq.clone(),
            s11: freq.iter().map(|&x| measure(f(x))).collect(),
            s21: freq.iter().map(|_| C::new(0.0, 0.0)).collect(),
        };
        let mut m = CalMeasurements::default();
        m.add(Standard::Open, &sweep_of(&|f| kit.open(f)));
        m.add(Standard::Short, &sweep_of(&|f| kit.short(f)));
        m.add(Standard::Load, &sweep_of(&|_| kit.load()));
        let mut thru = sweep_of(&|_| C::new(0.0, 0.0));
        thru.s21 = freq.iter().map(|_| C::new(0.4, 0.2)).collect();
        m.add(Standard::Thru, &thru);
        let cal = Calibration::compute(&m, &kit, "t", "").unwrap();

        let dut = C::new(0.3, -0.4);
        let mut raw = sweep_of(&|_| dut);
        raw.s21 = freq.iter().map(|_| C::new(0.2, 0.1)).collect(); // half the thru
        // off-grid sweep exercises interpolation
        raw.freq[3] += 1234.0;
        let out = cal.apply(&raw).unwrap();
        for (i, g) in out.s11.iter().enumerate() {
            assert!((g - dut).norm() < 1e-3, "point {i}: {g}");
        }
        assert!((out.s21[0] - C::new(0.5, 0.0)).norm() < 1e-9);
        assert!(!cal.covers(0.5e6, 900e6));
    }
}
