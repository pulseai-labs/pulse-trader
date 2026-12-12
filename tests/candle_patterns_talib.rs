//! The 17 candle patterns against TA-Lib, called live, on a long random series.
//!
//! `tests/candle_patterns.rs` pins each pattern to TA-Lib output recorded in
//! the reference CSVs. This suite calls TA-Lib through its Rust crate, a
//! dev-dependency used as a black box and never linked into `pulse`, so a
//! pattern can be checked on any series without regenerating a fixture: here
//! 100,000 seeded bars, half of them opening away from the prior close so the
//! gap patterns fire too. Every bar must match, the warm-up `None`s included,
//! and every pattern must fire at least `FLOOR` times so none passes vacuously.
//!
//! Prices carry four decimals: two-decimal random prices produce the exact
//! ties the fixtures README's parity rule (definitions §6) describes.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use pulse::{Candle, CandlePatternName};
use rust_decimal::Decimal;
use ta_lib::Core;

mod support;

use support::candle_patterns_support as cp;
use support::rng::SplitMix64;

const CATALOG: [(CandlePatternName, &str); 17] = [
    (CandlePatternName::Doji, "CDLDOJI"),
    (CandlePatternName::DragonflyDoji, "CDLDRAGONFLYDOJI"),
    (CandlePatternName::GravestoneDoji, "CDLGRAVESTONEDOJI"),
    (CandlePatternName::Hammer, "CDLHAMMER"),
    (CandlePatternName::InvertedHammer, "CDLINVERTEDHAMMER"),
    (CandlePatternName::HangingMan, "CDLHANGINGMAN"),
    (CandlePatternName::ShootingStar, "CDLSHOOTINGSTAR"),
    (CandlePatternName::Marubozu, "CDLMARUBOZU"),
    (CandlePatternName::SpinningTop, "CDLSPINNINGTOP"),
    (CandlePatternName::Engulfing, "CDLENGULFING"),
    (CandlePatternName::Harami, "CDLHARAMI"),
    (CandlePatternName::Piercing, "CDLPIERCING"),
    (CandlePatternName::DarkCloudCover, "CDLDARKCLOUDCOVER"),
    (CandlePatternName::MorningStar, "CDLMORNINGSTAR"),
    (CandlePatternName::EveningStar, "CDLEVENINGSTAR"),
    (CandlePatternName::ThreeWhiteSoldiers, "CDL3WHITESOLDIERS"),
    (CandlePatternName::ThreeBlackCrows, "CDL3BLACKCROWS"),
];

const BARS: usize = 100_000;
const SEED: u64 = 1;
/// The rarest pattern, `ThreeBlackCrows`, fires 20 times on this series.
const FLOOR: usize = 10;

/// A random walk of four-decimal bars: half open at the prior close, half gap;
/// a quarter have a small body; each shadow is tiny half the time.
fn random_candles() -> Vec<Candle> {
    let mut rng = SplitMix64::new(SEED);
    let price = |x: f64| {
        Decimal::from_f64_retain(x)
            .expect("a finite price")
            .round_dp(4)
    };
    let mut close = 100_000.0;
    (0..BARS)
        .map(|bar| {
            let gapped = rng.next_f64() < 0.5;
            let open = if gapped {
                close + (rng.next_f64() - 0.5) * 200.0
            } else {
                close
            };
            let small = rng.next_f64() < 0.25;
            close = open + (rng.next_f64() - 0.5) * if small { 20.0 } else { 600.0 };
            let tiny = rng.next_f64() < 0.5;
            let upper = rng.next_f64() * if tiny { 5.0 } else { 300.0 };
            let tiny = rng.next_f64() < 0.5;
            let lower = rng.next_f64() * if tiny { 5.0 } else { 300.0 };
            let time = i64::try_from(bar).expect("the bar index fits an i64");
            Candle {
                open_time: time,
                close_time: time,
                open: price(open),
                high: price(open.max(close) + upper),
                low: price(open.min(close) - lower),
                close: price(close),
                volume: Decimal::from(1),
                funding_rate: None,
            }
        })
        .collect()
}

/// TA-Lib's value on every bar, `None` before its first output.
fn talib(name: &str, open: &[f64], high: &[f64], low: &[f64], close: &[f64]) -> Vec<Option<i32>> {
    let core = Core::new();
    let mut out = vec![0; open.len()];
    let (o, h, l, c, end) = (open, high, low, close, open.len() - 1);
    let range = match name {
        "CDLDOJI" => core.cdldoji(0, end, o, h, l, c, &mut out),
        "CDLDRAGONFLYDOJI" => core.cdldragonflydoji(0, end, o, h, l, c, &mut out),
        "CDLGRAVESTONEDOJI" => core.cdlgravestonedoji(0, end, o, h, l, c, &mut out),
        "CDLHAMMER" => core.cdlhammer(0, end, o, h, l, c, &mut out),
        "CDLINVERTEDHAMMER" => core.cdlinvertedhammer(0, end, o, h, l, c, &mut out),
        "CDLHANGINGMAN" => core.cdlhangingman(0, end, o, h, l, c, &mut out),
        "CDLSHOOTINGSTAR" => core.cdlshootingstar(0, end, o, h, l, c, &mut out),
        "CDLMARUBOZU" => core.cdlmarubozu(0, end, o, h, l, c, &mut out),
        "CDLSPINNINGTOP" => core.cdlspinningtop(0, end, o, h, l, c, &mut out),
        "CDLENGULFING" => core.cdlengulfing(0, end, o, h, l, c, &mut out),
        "CDLHARAMI" => core.cdlharami(0, end, o, h, l, c, &mut out),
        "CDLPIERCING" => core.cdlpiercing(0, end, o, h, l, c, &mut out),
        "CDLDARKCLOUDCOVER" => core.cdldarkcloudcover(0, end, o, h, l, c, 0.5, &mut out),
        "CDLMORNINGSTAR" => core.cdlmorningstar(0, end, o, h, l, c, 0.3, &mut out),
        "CDLEVENINGSTAR" => core.cdleveningstar(0, end, o, h, l, c, 0.3, &mut out),
        "CDL3WHITESOLDIERS" => core.cdl3whitesoldiers(0, end, o, h, l, c, &mut out),
        "CDL3BLACKCROWS" => core.cdl3blackcrows(0, end, o, h, l, c, &mut out),
        _ => unreachable!("{name} is not in the catalog"),
    }
    .unwrap_or_else(|code| panic!("{name}: TA-Lib returned {code:?}"));
    let defined = range.beg_idx..range.beg_idx + range.count;
    (0..open.len())
        .map(|bar| defined.contains(&bar).then(|| out[bar - range.beg_idx]))
        .collect()
}

#[test]
fn every_pattern_matches_talib_on_every_bar_of_a_random_series() {
    let candles = random_candles();
    // The crate takes `f64`: each price goes through its exact decimal string,
    // as a CSV reader would.
    let column = |field: fn(&Candle) -> Decimal| -> Vec<f64> {
        candles
            .iter()
            .map(|candle| field(candle).to_string().parse().expect("a price parses"))
            .collect()
    };
    let (open, high, low, close) = (
        column(|c| c.open),
        column(|c| c.high),
        column(|c| c.low),
        column(|c| c.close),
    );

    let mut failures = Vec::new();
    for (pattern, name) in CATALOG {
        let ours = cp::stream(&candles, pattern);
        let reference: Vec<Option<Decimal>> = talib(name, &open, &high, &low, &close)
            .into_iter()
            .map(|value| value.map(Decimal::from))
            .collect();
        let differing: Vec<usize> = (0..BARS)
            .filter(|&bar| ours[bar] != reference[bar])
            .collect();
        if let Some(&bar) = differing.first() {
            failures.push(format!(
                "{name}: {} bar(s) differ, first at bar {bar}: pulse {:?}, TA-Lib {:?}",
                differing.len(),
                ours[bar],
                reference[bar],
            ));
        }
        let fired = reference
            .iter()
            .filter(|value| value.is_some_and(|v| !v.is_zero()))
            .count();
        if fired < FLOOR {
            failures.push(format!(
                "{name} fires {fired} time(s), under the floor of {FLOOR}"
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "TA-Lib parity on {BARS} random bars (seed {SEED}):\n{}",
        failures.join("\n")
    );
}
