//! r7.s3.w4 — `pulse fetch-data <PAIR>` with no `--tf` refreshes every held timeframe together (#509), and the
//! snapshot top-up waits the settle period and re-reads its boundary candle (#532). Offline: scripted REST pages and a
//! `FakeClock`, never the network.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;
use std::future::Future;
use std::str::FromStr;
use std::sync::{Arc, Mutex, PoisonError};

use pulse::{
    BinanceDataSource, Candle, CandleSeriesRepository, CandleStore, DataError, DataVersion,
    FakeClock, FetchArgs, MonthOutcome, MonthSource, PageSource, Pair, SettlePolicy, TfOutcome,
    Timeframe, ensure_one_tf, run_fetch_data,
};
use rust_decimal::Decimal;
use tempfile::TempDir;

const M15: i64 = 900_000;
const H4: i64 = 14_400_000;
const D1: i64 = 86_400_000;

/// 2026-01-01T00:00:00Z.
const D0: i64 = 1_767_225_600_000;

/// One minute after D0's daily bar closes: every bar the pages name has settled.
const NOW_MS: i64 = D0 + D1 + 60_000;

fn btc() -> Pair {
    Pair::new("BTCUSDT")
}

fn dec(s: &str) -> Decimal {
    Decimal::from_str(s).unwrap()
}

fn candle(open_time: i64, step: i64, close: &str) -> Candle {
    Candle {
        open_time,
        close_time: open_time + step - 1,
        open: dec("100"),
        high: dec("200"),
        low: dec("50"),
        close: dec(close),
        volume: dec("1"),
        funding_rate: None,
    }
}

fn klines(step: i64, rows: &[(i64, &str)]) -> Vec<u8> {
    let body: Vec<String> = rows
        .iter()
        .map(|(open, close)| {
            format!(
                "[{open},\"100\",\"200\",\"50\",\"{close}\",\"1\",{ct},\"0\",0,\"0\",\"0\",\"0\"]",
                ct = open + step - 1
            )
        })
        .collect();
    format!("[{}]", body.join(",")).into_bytes()
}

fn store() -> (CandleStore, TempDir) {
    let tmp = TempDir::new().unwrap();
    (CandleStore::with_base_dir(tmp.path().to_path_buf()), tmp)
}

fn seed(store: &CandleStore, tf: Timeframe, step: i64, opens: &[i64]) -> DataVersion {
    let candles = opens
        .iter()
        .map(|&open| candle(open, step, "100"))
        .collect();
    store.commit(&btc(), tf, candles).unwrap().series.version
}

fn held_args(from: Option<&str>) -> FetchArgs {
    FetchArgs {
        pair: "BTCUSDT".to_owned(),
        tf: vec![],
        years: None,
        from: from.map(str::to_owned),
        json: false,
    }
}

/// A bulk source with no archive: any run that reaches it fails.
struct NoBulk;

impl MonthSource for NoBulk {
    fn load_month(
        &self,
        _pair: &Pair,
        _timeframe: Timeframe,
        _year: i32,
        _month: u32,
    ) -> impl Future<Output = Result<MonthOutcome, DataError>> + Send {
        std::future::ready(Err(DataError::Io(
            "no bulk archive in this test".to_owned(),
        )))
    }
}

/// Scripted REST pages keyed by `(interval, startTime)`; records the interval of every klines request.
struct HeldRest {
    klines: HashMap<(String, i64), Vec<u8>>,
    asked: Arc<Mutex<Vec<String>>>,
}

impl HeldRest {
    fn new(pages: Vec<((&str, i64), Vec<u8>)>) -> Self {
        Self {
            klines: pages
                .into_iter()
                .map(|((tf, start), body)| ((tf.to_owned(), start), body))
                .collect(),
            asked: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

fn query<'a>(url: &'a str, key: &str) -> Option<&'a str> {
    url.split(['?', '&'])
        .find_map(|part| part.strip_prefix(key)?.strip_prefix('='))
}

impl PageSource for HeldRest {
    fn get(&self, url: &str) -> impl Future<Output = Result<Vec<u8>, DataError>> + Send {
        let found = if url.contains("/fapi/v1/fundingRate") {
            Some(b"[]".to_vec())
        } else {
            let interval = query(url, "interval").unwrap().to_owned();
            let start: i64 = query(url, "startTime").unwrap().parse().unwrap();
            self.asked
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(interval.clone());
            self.klines.get(&(interval, start)).cloned()
        };
        let url = url.to_owned();
        async move { found.ok_or_else(|| DataError::Io(format!("unscripted REST URL: {url}"))) }
    }
}

/// The intervals in the order first asked.
fn first_asked(asked: &Mutex<Vec<String>>) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    for tf in asked.lock().unwrap_or_else(PoisonError::into_inner).iter() {
        if !seen.contains(tf) {
            seen.push(tf.clone());
        }
    }
    seen
}

fn held_pages() -> Vec<((&'static str, i64), Vec<u8>)> {
    vec![
        (
            ("15m", D0 + 3 * M15),
            klines(M15, &[(D0 + 3 * M15, "100"), (D0 + 4 * M15, "101")]),
        ),
        (("15m", D0 + 4 * M15 + 1), b"[]".to_vec()),
        (
            ("4h", D0 + H4),
            klines(H4, &[(D0 + H4, "100"), (D0 + 2 * H4, "101")]),
        ),
        (("4h", D0 + 2 * H4 + 1), b"[]".to_vec()),
        (
            ("1d", D0 - D1),
            klines(D1, &[(D0 - D1, "100"), (D0, "101")]),
        ),
        (("1d", D0 + 1), b"[]".to_vec()),
    ]
}

fn seed_m15(store: &CandleStore) -> DataVersion {
    seed(
        store,
        Timeframe::M15,
        M15,
        &[D0, D0 + M15, D0 + 2 * M15, D0 + 3 * M15],
    )
}

fn seed_h4(store: &CandleStore) -> DataVersion {
    seed(store, Timeframe::H4, H4, &[D0, D0 + H4])
}

fn seed_d1(store: &CandleStore) -> DataVersion {
    seed(store, Timeframe::D1, D1, &[D0 - 2 * D1, D0 - D1])
}

/// Run `fetch-data` for `args` at `NOW_MS` over `held_pages`; return the outcome and the asked intervals.
async fn run_held(store: &CandleStore, args: &FetchArgs) -> (anyhow::Result<()>, Vec<String>) {
    let rest = HeldRest::new(held_pages());
    let asked = Arc::clone(&rest.asked);
    let source = BinanceDataSource::new(NoBulk, rest, FakeClock::at(NOW_MS));
    let outcome = run_fetch_data(&source, store, &FakeClock::at(NOW_MS), args).await;
    (outcome, first_asked(&asked))
}

fn head(store: &CandleStore, tf: Timeframe) -> pulse::CandleSeries {
    store.load_head(&btc(), tf).unwrap().unwrap().series
}

/// `HEAD` moved off `seeded`, the seed snapshot stayed, and the last candle is the fetched one.
fn assert_advanced(store: &CandleStore, tf: Timeframe, seeded: &DataVersion, last_open: i64) {
    let series = head(store, tf);
    assert_ne!(&series.version, seeded, "{tf:?}: HEAD must move");
    store
        .load_version(&btc(), tf, seeded)
        .expect("the seed snapshot still exists");
    let last = series.candles.last().unwrap();
    assert_eq!(last.open_time, last_open, "{tf:?}");
    assert_eq!(last.close, dec("101"), "{tf:?}");
}

// ---- the held refresh (#509) ----------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_refresh_advances_every_held_timeframe_in_order() {
    let (store, _tmp) = store();
    let m15 = seed_m15(&store);
    let h4 = seed_h4(&store);
    let d1 = seed_d1(&store);

    let (outcome, asked) = run_held(&store, &held_args(None)).await;

    outcome.expect("every held timeframe refreshes");
    assert_advanced(&store, Timeframe::M15, &m15, D0 + 4 * M15);
    assert_advanced(&store, Timeframe::H4, &h4, D0 + 2 * H4);
    assert_advanced(&store, Timeframe::D1, &d1, D0);
    assert_eq!(asked, ["15m", "4h", "1d"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_refresh_skips_a_timeframe_the_pair_does_not_hold() {
    let (store, _tmp) = store();
    let h4 = seed_h4(&store);

    let (outcome, asked) = run_held(&store, &held_args(None)).await;

    outcome.expect("the one held timeframe refreshes");
    assert_advanced(&store, Timeframe::H4, &h4, D0 + 2 * H4);
    assert!(store.read_head(&btc(), Timeframe::M15).unwrap().is_none());
    assert!(store.read_head(&btc(), Timeframe::D1).unwrap().is_none());
    assert_eq!(asked, ["4h"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_refresh_refuses_a_pair_holding_no_snapshot_and_names_tf() {
    let (store, _tmp) = store();

    let (outcome, asked) = run_held(&store, &held_args(None)).await;

    let err = outcome.expect_err("nothing held is a refusal").to_string();
    assert!(err.contains("BTCUSDT holds no snapshot yet"), "{err}");
    assert!(err.contains("--tf"), "{err}");
    assert!(asked.is_empty(), "nothing is fetched: {asked:?}");
    for tf in [Timeframe::M15, Timeframe::H4, Timeframe::D1] {
        assert!(store.read_head(&btc(), tf).unwrap().is_none(), "{tf:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_refresh_fails_a_broken_head_and_still_refreshes_the_rest() {
    let (store, _tmp) = store();
    let m15 = seed_m15(&store);
    let broken = store.head_path(&btc(), Timeframe::H4);
    std::fs::create_dir_all(broken.parent().unwrap()).unwrap();
    std::fs::write(&broken, "0123456789abcdef").unwrap();

    let (outcome, asked) = run_held(&store, &held_args(None)).await;

    let err = outcome
        .expect_err("the broken HEAD fails the run")
        .to_string();
    assert!(err.contains("1 timeframe(s) failed: 4h"), "{err}");
    assert_advanced(&store, Timeframe::M15, &m15, D0 + 4 * M15);
    assert_eq!(asked, ["15m"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_refresh_applies_a_named_window_to_each_held_timeframe() {
    let (store, _tmp) = store();
    seed_m15(&store);

    // The window starts at HEAD's first candle: a top-up, no bulk.
    let (outcome, _) = run_held(&store, &held_args(Some("2026-01-01"))).await;
    outcome.expect("a window at the first open tops up");

    // An earlier window backfills, and `NoBulk` refuses before any REST page. A run that
    // ignored the window would top up instead and ask one.
    let (outcome, asked) = run_held(&store, &held_args(Some("2025-11-01"))).await;
    let err = outcome.expect_err("the backfill must fail").to_string();
    assert!(err.contains("1 timeframe(s) failed: 15m"), "{err}");
    assert!(
        asked.is_empty(),
        "the named window must reach the backfill, not a top-up: {asked:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_explicit_tf_still_needs_a_window() {
    let (store, _tmp) = store();
    let args = FetchArgs {
        tf: vec!["M15".to_owned()],
        ..held_args(None)
    };

    let (outcome, asked) = run_held(&store, &args).await;

    let err = outcome
        .expect_err("--tf without a window is refused")
        .to_string();
    assert!(
        err.contains("exactly one of --years or --from is required"),
        "{err}"
    );
    assert!(asked.is_empty(), "{asked:?}");
}

// ---- the settle wait and the boundary re-read (#532) ------------------------

/// `ensure_one_tf` on the 15m series at `now`, over `pages`; returns the summary.
async fn ensure_m15(
    store: &CandleStore,
    now: i64,
    pages: Vec<((&str, i64), Vec<u8>)>,
) -> pulse::TfSummary {
    let source = BinanceDataSource::new(NoBulk, HeldRest::new(pages), FakeClock::at(now));
    match ensure_one_tf(
        &source,
        store,
        &FakeClock::at(now),
        &btc(),
        Timeframe::M15,
        D0,
    )
    .await
    {
        TfOutcome::Ok(summary) => summary,
        TfOutcome::Failed { error, .. } => panic!("15m failed: {error}"),
    }
}

/// #532's issue test: a bar inside the settle period is not stored; the next run stores it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn settle_a_bar_inside_the_settle_period_waits_for_the_next_run() {
    let (store, _tmp) = store();
    let seeded = seed_m15(&store);
    let n = D0 + 4 * M15;
    let pages = |n_close: &str| {
        vec![
            (
                ("15m", D0 + 3 * M15),
                klines(
                    M15,
                    &[(D0 + 3 * M15, "100"), (n, n_close), (n + M15, "100")],
                ),
            ),
            (("15m", n + M15 + 1), b"[]".to_vec()),
        ]
    };

    // Run 1 at `n`'s first closed instant: still inside the settle period.
    let first = ensure_m15(&store, n + M15, pages("100")).await;
    assert_eq!(first.action, "up-to-date");
    assert_eq!(head(&store, Timeframe::M15).version, seeded);

    // Run 2 once the settle period has passed, with the revised close.
    let settled = n + M15 + SettlePolicy::DEFAULT.settle_ms;
    let second = ensure_m15(&store, settled, pages("101")).await;
    assert_eq!(second.action, "incremental");
    let series = head(&store, Timeframe::M15);
    let last = series.candles.last().unwrap();
    assert_eq!(last.open_time, n, "the forming n + M15 is not stored");
    assert_eq!(last.close, dec("101"));
}

fn boundary_pages(close: &str) -> Vec<((&'static str, i64), Vec<u8>)> {
    vec![
        (("15m", D0 + 3 * M15), klines(M15, &[(D0 + 3 * M15, close)])),
        (("15m", D0 + 3 * M15 + 1), b"[]".to_vec()),
    ]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn settle_the_next_top_up_replaces_a_revised_boundary_bar() {
    let (store, _tmp) = store();
    let seeded = seed_m15(&store);

    let summary = ensure_m15(&store, NOW_MS, boundary_pages("101")).await;

    assert_eq!(summary.action, "incremental");
    assert_eq!(summary.candle_count, 4);
    let series = head(&store, Timeframe::M15);
    assert_eq!(series.candles.last().unwrap().close, dec("101"));
    assert_ne!(series.version, seeded);
    store
        .load_version(&btc(), Timeframe::M15, &seeded)
        .expect("the seed snapshot still exists");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn settle_an_unchanged_boundary_bar_is_up_to_date() {
    let (store, _tmp) = store();
    let seeded = seed_m15(&store);

    let summary = ensure_m15(&store, NOW_MS, boundary_pages("100")).await;

    assert_eq!(summary.action, "up-to-date");
    assert_eq!(head(&store, Timeframe::M15).version, seeded);
}
