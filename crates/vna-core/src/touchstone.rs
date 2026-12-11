//! Touchstone (.s1p / .s2p) and CSV export, Touchstone import.

use crate::analysis::{db, impedance, swr};
use crate::{Sweep, C};
use std::fmt::Write;

/// `ports` is 1 (S11 only) or 2 (S11, S21; S12 and S22 are not measured by a NanoVNA and written as 0).
pub fn write(s: &Sweep, ports: u8) -> String {
    let mut out = String::from("! Exported by NanoVNA Studio\n# HZ S RI R 50\n");
    for i in 0..s.len() {
        let (a, b) = (s.s11[i], s.s21[i]);
        let _ = if ports == 1 {
            writeln!(out, "{:.0} {:.9} {:.9}", s.freq[i], a.re, a.im)
        } else {
            writeln!(out, "{:.0} {:.9} {:.9} {:.9} {:.9} 0 0 0 0", s.freq[i], a.re, a.im, b.re, b.im)
        };
    }
    out
}

pub fn write_csv(s: &Sweep) -> String {
    let mut out = String::from("freq_hz,s11_re,s11_im,s11_db,swr,r_ohm,x_ohm,s21_re,s21_im,s21_db,s21_phase_deg\n");
    for i in 0..s.len() {
        let (a, b) = (s.s11[i], s.s21[i]);
        let z = impedance(a);
        let _ = writeln!(
            out,
            "{:.0},{:.9},{:.9},{:.3},{:.4},{:.4},{:.4},{:.9},{:.9},{:.3},{:.3}",
            s.freq[i], a.re, a.im, db(a), swr(a), z.re, z.im, b.re, b.im, db(b), b.arg().to_degrees()
        );
    }
    out
}

pub fn parse(text: &str) -> Result<Sweep, String> {
    let (mut mult, mut fmt, mut z0): (f64, String, f64) = (1e9, "MA".to_string(), 50.0); // Touchstone defaults: GHz S MA R 50
    let mut nums: Vec<f64> = Vec::new();
    let mut cols = 0; // numbers on the first data row: 3 for .s1p, 9 for .s2p
    for line in text.lines() {
        let line = line.split('!').next().unwrap().trim();
        if line.is_empty() {
            continue;
        }
        if let Some(opt) = line.strip_prefix('#') {
            let toks: Vec<String> = opt.split_whitespace().map(|t| t.to_uppercase()).collect();
            let mut it = toks.iter();
            while let Some(t) = it.next() {
                match t.as_str() {
                    "HZ" => mult = 1.0,
                    "KHZ" => mult = 1e3,
                    "MHZ" => mult = 1e6,
                    "GHZ" => mult = 1e9,
                    "RI" | "MA" | "DB" => fmt = t.clone(),
                    "S" => {}
                    "R" => z0 = it.next().and_then(|v| v.parse().ok()).unwrap_or(50.0),
                    other => return Err(format!("Unsupported Touchstone option '{other}' (only S-parameters)")),
                }
            }
            continue;
        }
        let before = nums.len();
        for t in line.split_whitespace() {
            nums.push(t.parse().map_err(|_| format!("Bad number '{t}'"))?);
        }
        if cols == 0 {
            cols = nums.len() - before;
        }
    }
    if (z0 - 50.0).abs() > 1e-9 {
        return Err(format!("Reference impedance {z0} ohm is not supported, only 50 ohm"));
    }
    if !(cols == 3 || cols == 9) || nums.len() % cols != 0 {
        return Err("File is neither .s1p nor .s2p data".into());
    }
    let pair = |a: f64, b: f64| match fmt.as_str() {
        "RI" => C::new(a, b),
        "MA" => C::from_polar(a, b.to_radians()),
        _ => C::from_polar(10f64.powf(a / 20.0), b.to_radians()),
    };
    let mut s = Sweep::default();
    for row in nums.chunks(cols) {
        s.freq.push(row[0] * mult);
        s.s11.push(pair(row[1], row[2]));
        s.s21.push(if cols == 9 { pair(row[3], row[4]) } else { C::new(0.0, 0.0) });
    }
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_s2p_and_parse_ma_mhz() {
        let s = Sweep {
            freq: vec![1e6, 2e6],
            s11: vec![C::new(0.5, -0.25), C::new(0.1, 0.2)],
            s21: vec![C::new(0.0, 0.9), C::new(-0.3, 0.0)],
        };
        let back = parse(&write(&s, 2)).unwrap();
        assert_eq!(back.freq, s.freq);
        assert!((back.s21[1] - s.s21[1]).norm() < 1e-9);

        let ma = parse("# MHz S MA R 50\n1 0.5 90\n2 1 180 ! comment\n").unwrap();
        assert_eq!(ma.freq, vec![1e6, 2e6]);
        assert!((ma.s11[0] - C::new(0.0, 0.5)).norm() < 1e-12);
        assert!(parse("# Hz Z RI R 50\n1 1 1").is_err());
    }
}
