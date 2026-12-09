// The Chart tab's rendered tests (r5.s2.w2) — the ADAPTER IS MOCKED, because jsdom has
// no canvas and this file is about what the screen decides, not about what the library
// paints. The adapter's own test (`../chart/adapter.test.ts`) is the one that touches
// `lightweight-charts`, also mocked.
//
// `App` is rendered with the fragment under test, the way `SettingsScreen.test.tsx`
// and `BacktestLabScreen.test.tsx` do: the ROUTES row, the shell, the deep link and the
// screen are then all under test together, and a screen mounted without the shell it
// lives in would throw.
//
// Every case here is one of the spec's own: the free open, the run deep link, the leg
// switch and the over-cap window (with the amendment that a trade outside the loaded
// window re-reads around itself rather than scrolling to a bar that is not drawn), the
// holdout note, `notDrawn`, the empty/loading/failed states, and the About credit line.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The Node runtime globals vitest always runs on (the same pattern `chart/palette.test.ts` uses — this
 *  toolchain ships no `@types/node`). */
const nodeRuntime = (globalThis as unknown as {
  process: { cwd(): string; getBuiltinModule(id: string): unknown };
}).process;

interface FsLike {
  readFileSync(path: string, encoding: "utf8"): string;
}
const fs = nodeRuntime.getBuiltinModule("node:fs") as FsLike;

const h = vi.hoisted(() => ({
  adapter: {
    setCandles: vi.fn(),
    setOverlays: vi.fn(),
    setTrades: vi.fn(),
    setMarks: vi.fn(),
    setSelectedTrade: vi.fn(),
    setHoldout: vi.fn(),
    onCandleClick: vi.fn(),
    onCrosshairMove: vi.fn(),
    clearCrosshair: vi.fn(),
    showLatest: vi.fn(),
    centerOn: vi.fn(),
    zoom: vi.fn(),
    destroy: vi.fn(),
  },
}));

vi.mock("../chart/adapter", () => ({
  createChartAdapter: vi.fn(() => h.adapter),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(() => Promise.resolve("0.1.6")),
}));

const statusMock = vi.fn();

vi.mock("../bindings", () => ({
  commands: {
    serverStatus: () => statusMock(),
    serverConnect: vi.fn(),
    serverAddress: vi.fn().mockResolvedValue({ status: "ok", data: null }),
    serverDisconnect: vi.fn().mockResolvedValue({ status: "ok", data: null }),
    credentialStatus: vi.fn().mockResolvedValue("env"),
    paperSessions: vi.fn().mockResolvedValue({ status: "ok", data: [] }),
    getBacktestRun: vi.fn(),
    chartData: vi.fn(),
    listMarks: vi.fn(),
    writeMark: vi.fn(),
    withdrawMark: vi.fn(),
  },
}));

import { App } from "../App";
import { commands } from "../bindings";
import type {
  BacktestRunDto,
  BusErrorCode,
  ChartCandleDto,
  ChartDataDto,
  ChartOverlayDto,
  ChartRunDto,
  ChartTradeDto,
  MarkDto,
  MarkListDto,
  ServerStatus,
  TradeRowDto,
} from "../bindings";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const DAY = 86_400_000;
/** 2025-01-01T00:00Z — the run's own first bar, and the fixtures' anchor. */
const FIRST = 1_735_689_600_000;
/** The run's own last bar: 400 days later, so its 15m leg is far over the cap
 *  (38,401 bars) while its 4h leg is not (2,401 bars). */
const LAST = FIRST + 400 * DAY;
/** 2025-04-11T00:00Z — the first trade's entry, inside the primary span. */
const ENTRY = FIRST + 100 * DAY;
/** 2025-03-27T00:00Z — the second trade's entry, 15 days before the first. */
const EARLIER_ENTRY = FIRST + 85 * DAY;
const TF_MS_15M = 900_000;
/** The higher timeframe's own bar, and the plan's half-width on it. */
const TF_MS_4H = 14_400_000;
/** The window's half-width: ±500 bars, the plan's own reading. */
const HALF = 500 * TF_MS_15M;
const HALF_4H = 500 * TF_MS_4H;

const SERIES_OVERLAYS: ChartOverlayDto[] = [
  { kind: "level", label: "support:3-3-0.005-2-100", values: [null, "93460.2"] },
  { kind: "line", label: "ema:20", values: ["90000", "90100"] },
  {
    kind: "pivot",
    label: "pivot_low:2-2",
    events: [{ confirmTime: String(FIRST + DAY), peakTime: String(FIRST), price: "92796.5" }],
  },
  { kind: "pattern", label: "cdl:engulfing", events: [{ time: String(FIRST), value: "100" }] },
];

function candle(t: number): ChartCandleDto {
  return { t: String(t), o: "93548.8", h: "94449.2", l: "93460.2", c: "93810", v: "13962.019" };
}

function trade(over: Partial<ChartTradeDto>): ChartTradeDto {
  return {
    side: "long",
    entryTime: String(ENTRY),
    entryPrice: "90000",
    exitTime: String(ENTRY + DAY),
    exitPrice: "92000",
    exitReason: "take_profit",
    realizedR: "2",
    stopPrice: null,
    armBarTime: null,
    htfArmBarTime: null,
    dipBarTime: null,
    triggerBarTime: null,
    ...over,
  };
}

/** One stored trade in the RUN read's own shape (`TradeRowDto`) — what
 *  `getBacktestRun` answers with, which is the tab's first source of trades. */
function tradeRow(over: Partial<TradeRowDto> = {}): TradeRowDto {
  return {
    direction: "long",
    qty: "0.1",
    entryPrice: "90000",
    exitPrice: "92000",
    entrySignalTime: String(ENTRY),
    entryFillTime: String(ENTRY),
    exitSignalTime: String(ENTRY + DAY),
    exitFillTime: String(ENTRY + DAY),
    feesTotal: "1.8",
    fundingTotal: "0",
    slippageTotal: "0.9",
    realizedPnl: "180",
    realizedR: "2",
    mfeR: "2.4",
    maeR: "-0.3",
    exitReason: "take_profit",
    source: "signal",
    regime: "trend_up",
    stopPrice: "89000",
    ...over,
  };
}

function runLayer(over: Partial<ChartRunDto> = {}): ChartRunDto {
  return {
    runId: "run-1",
    versionId: "v-1",
    series: "htf",
    trades: [trade({})],
    overlays: SERIES_OVERLAYS,
    notDrawn: ["rsi:14"],
    ...over,
  };
}

function chartDto(over: Partial<ChartDataDto> = {}): ChartDataDto {
  return {
    pair: "BTCUSDT",
    timeframe: "4h",
    dataVersion: "9a1dcf67cf4ea260",
    // Two bars: the run's own first and last, so a trade inside the run's span is a
    // bar this window already holds (which is what makes "centre, don't re-read" the
    // right answer for it).
    candles: [candle(FIRST), candle(LAST)],
    holdout: null,
    run: null,
    ...over,
  };
}

/** The read's DTO, wrapped as the command's `typedError` union answers it. */
function ok<T>(data: T): { status: "ok"; data: T } {
  return { status: "ok", data };
}

function failure(message: string, code: BusErrorCode = "validation") {
  return {
    status: "error" as const,
    error: {
      code,
      message,
      run_id: null,
      session_id: null,
      child_run_id: null,
    },
  };
}

/** One example-trade mark, as `listMarks` reads it (r5.s3.w1). Times are ms strings. */
function mark(over: Partial<MarkDto> = {}): MarkDto {
  return {
    markId: "mark-1",
    pair: "BTCUSDT",
    timeframe: "4h",
    barTime: String(FIRST),
    side: "long",
    setup: "support-rejection longs",
    note: null,
    writer: { kind: "trader", name: "Alice", selfReported: false },
    dataVersion: "9a1dcf67cf4ea260",
    createdAt: String(FIRST + TF_MS_4H),
    ...over,
  };
}

/** The list read's DTO, wrapped as the command's `typedError` union answers it. */
function markList(over: Partial<MarkListDto> = {}): MarkListDto {
  return { marks: [], hiddenByHoldout: null, ...over };
}

/** A promise the test settles itself, so that two reads' answers can be made to arrive
 *  in an order the server would never be asked for (CR5). */
function deferred<T>() {
  let resolve!: (answer: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

/** Open run-old on its 4h leg with that chart read left in flight, then move the
 *  fragment to run-new while it is still pending. The new run's own read is the
 *  caller's to settle, so each test below fixes the order of the two answers. */
async function switchRunWhileChartPending(
  oldChart: ReturnType<typeof deferred<unknown>>,
  newRunRead: ReturnType<typeof deferred<unknown>>,
) {
  vi.mocked(commands.getBacktestRun)
    .mockResolvedValueOnce(ok(runDto({ runId: "run-old", trades: [tradeRow()] })) as never)
    .mockReturnValueOnce(newRunRead.promise as never);
  vi.mocked(commands.chartData).mockReturnValue(oldChart.promise as never);

  await open("#/chart?run=run-old");
  await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));

  window.location.hash = "#/chart?run=run-new";
  fireEvent(window, new HashChangeEvent("hashchange"));
  await waitFor(() => expect(commands.getBacktestRun).toHaveBeenCalledTimes(2));
}

/** The run DTO the screen reads its pair, both timeframes and its span from. Only the
 *  fields the chart reads are populated: it is a read of the run, not the Lab's whole
 *  result. */
function runDto(over: Partial<BacktestRunDto> = {}): BacktestRunDto {
  return {
    runId: "run-1",
    strategyVersionId: "v-1",
    pair: "BTCUSDT",
    primaryTimeframe: "15m",
    primaryDataVersion: "dv-primary",
    htfTimeframe: "4h",
    htfDataVersion: "dv-htf",
    d1DataVersion: null,
    usesHtf: true,
    firstOpenTimeMs: String(FIRST),
    lastCloseTimeMs: String(LAST),
    // The run read always carries the run's stored trades (the chart tab reads them
    // before any chart read: CR1), so the fixture carries them too, empty by default.
    trades: [],
    ...over,
  } as unknown as BacktestRunDto;
}

function okStatus(): { status: "ok"; data: ServerStatus } {
  return {
    status: "ok",
    data: {
      state: "up",
      binary_version: "0.1.0",
      engine_fingerprint: "f0dbdf5748d38d5c",
      reason: null,
      role: null,
    },
  };
}

/** Render the app on a fragment and wait for the screen to exist. */
async function open(hash: string) {
  window.location.hash = hash;
  render(<App />);
  await screen.findByRole("region", { name: "Chart" });
}

beforeEach(() => {
  statusMock.mockReset();
  statusMock.mockResolvedValue(okStatus());
  for (const fn of Object.values(h.adapter)) fn.mockClear();
  vi.mocked(commands.getBacktestRun).mockReset();
  vi.mocked(commands.getBacktestRun).mockResolvedValue(ok(runDto()));
  vi.mocked(commands.chartData).mockReset();
  // The common case is a run open, so that is the standing answer; the free-chart case
  // sets its own.
  vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto({ run: runLayer() })));
  // No marks by default: every existing case below is about the chart, not the marks,
  // and a hanging or failing marks read would put a state message on its screen.
  vi.mocked(commands.listMarks).mockReset();
  vi.mocked(commands.listMarks).mockResolvedValue(ok(markList()));
  vi.mocked(commands.writeMark).mockReset();
  vi.mocked(commands.withdrawMark).mockReset();
});

afterEach(() => {
  window.location.hash = "";
});

// ---------------------------------------------------------------------------

describe("opening the Chart tab", () => {
  it("opens on BTCUSDT 4h with no run, and draws the candles it read", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");

    await waitFor(() =>
      expect(commands.chartData).toHaveBeenCalledWith({
        pair: "BTCUSDT",
        timeframe: "4h",
        fromMs: null,
        toMs: null,
        runId: null,
      }),
    );
    expect(commands.getBacktestRun).not.toHaveBeenCalled();
    await waitFor(() => expect(h.adapter.showLatest).toHaveBeenCalled());
    expect(h.adapter.setCandles).toHaveBeenCalledWith(chartDto().candles);
    expect(h.adapter.setOverlays).toHaveBeenCalledWith([]);
    expect(
      screen.getByText("No run is open, so there are no trades to draw."),
    ).toBeTruthy();
  });

  it("opens the run the fragment names, reading it for its pair and both timeframes", async () => {
    await open("#/chart?run=run-1");

    await waitFor(() =>
      expect(commands.getBacktestRun).toHaveBeenCalledWith({ runId: "run-1" }),
    );
    // The run's rule was compiled on its higher timeframe (`usesHtf`), so that is
    // the leg whose overlays exist: the tab opens where the rule's values live.
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenCalledWith({
        pair: "BTCUSDT",
        timeframe: "4h",
        fromMs: null,
        toMs: null,
        runId: "run-1",
      }),
    );
    expect(await screen.findByText("Backtest run run-1 · 4h")).toBeTruthy();
  });

  it("draws a run's overlays and trades through the adapter", async () => {
    await open("#/chart?run=run-1");

    await waitFor(() => expect(h.adapter.setOverlays).toHaveBeenCalled());
    expect(h.adapter.setOverlays).toHaveBeenCalledWith(SERIES_OVERLAYS);
    expect(h.adapter.setTrades).toHaveBeenCalledWith([trade({})]);
    expect(await screen.findByText("Not drawn on the 4h leg")).toBeTruthy();
    expect(screen.getByText("rsi:14")).toBeTruthy();
  });
});

describe("the leg switch", () => {
  it("asks for a trade before it reads a leg whose whole span is over the bar cap", async () => {
    await open("#/chart?run=run-1");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));

    const card = (await screen.findByText(/more than one read/)).closest(".cv-card") as Element;
    expect(card.querySelector("b")?.textContent).toBe("The whole run at 15m is 38,401 bars");
    expect(card.querySelector("p")?.textContent).toBe(
      "That is more than one read (the cap is 20,000). Pick a trade to load 15m around it, or go to a date.",
    );
    // Nothing was read: a read the server would refuse with the cap is not sent.
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    expect(h.adapter.setCandles).toHaveBeenCalledTimes(1);
  });

  it("clears the failed leg's error when the leg the trader picks is only asking for a trade", async () => {
    // The 4h leg's read fails. The trader then switches to the 15m leg, which is over
    // the cap: no read for 15m is attempted at all, so the 4h read's error is not this
    // leg's and must not stand under the 15m notice — the notice is the whole truth,
    // and what it asks for (a trade of the run's own) is still there to pick.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ trades: [tradeRow()] })) as never,
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      failure("the chart read refused", "validation") as never,
    );
    await open("#/chart?run=run-1");
    expect(await screen.findByRole("alert")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));

    expect(await screen.findByText(/Pick a trade to load 15m around it/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // The run's own stored trades are still the selector the notice asks about.
    const table = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(table).getAllByRole("button")).toHaveLength(1);
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("reads a window around the selected trade once one is picked", async () => {
    await open("#/chart?run=run-1");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    await screen.findByText(/more than one read/);

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(ENTRY - HALF),
        toMs: String(ENTRY + HALF),
        runId: "run-1",
      }),
    );
  });

  it("re-reads around a trade whose entry bar is not in the loaded window (amendment B)", async () => {
    // The flow the amendment is about: switch to the 15m leg, pick a trade to load a
    // window around it, and then pick the OTHER trade — whose entry bar is not in that
    // window. Its row is in the table (the read returned it: it entered before the
    // window and exited inside it), so the tab must read around that bar, never scroll
    // to a bar that was never loaded.
    vi.mocked(commands.chartData)
      // the mount read, on the run's 4h leg, whose span fits in one read
      .mockResolvedValueOnce(ok(chartDto({ run: runLayer() })))
      // every read after it: the 15m window, holding both trades
      .mockResolvedValue(
        ok(
          chartDto({
            timeframe: "15m",
            candles: [candle(ENTRY - HALF), candle(ENTRY + HALF)],
            run: runLayer({
              series: "primary",
              trades: [
                trade({}),
                trade({
                  entryTime: String(EARLIER_ENTRY),
                  exitTime: String(ENTRY),
                  exitPrice: "88000",
                  realizedR: "-1",
                }),
              ],
            }),
          }),
        ),
      );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    // The 15m leg is over the cap, so the tab asks for a trade first; picking one
    // loads the window around its entry.
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    await screen.findByText(/more than one read/);
    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenNthCalledWith(2, {
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(ENTRY - HALF),
        toMs: String(ENTRY + HALF),
        runId: "run-1",
      }),
    );

    // Now the other trade, whose entry bar the loaded window does not hold.
    fireEvent.click(await screen.findByRole("button", { name: /^Trade 2, long/ }));

    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(EARLIER_ENTRY - HALF),
        toMs: String(EARLIER_ENTRY + HALF),
        runId: "run-1",
      }),
    );
  });

  it("centres the chart on a trade that is already drawn, without re-reading", async () => {
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    await waitFor(() => expect(h.adapter.centerOn).toHaveBeenCalledWith(String(ENTRY)));
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });
});

describe("a leg over the cap before any chart read (CR1)", () => {
  it("offers the run's own stored trades when the leg it opens on is over the cap", async () => {
    // A primary-only 15m run (no higher timeframe at all, so no leg switch exists) whose
    // whole span is 38,401 bars: the tab can only ask for a trade. The run read already
    // carries that run's trades, so there is something to ask WITH.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          primaryTimeframe: "15m",
          htfTimeframe: null,
          usesHtf: false,
          trades: [
            tradeRow({}),
            tradeRow({
              direction: "short",
              entryFillTime: String(EARLIER_ENTRY),
              exitFillTime: String(EARLIER_ENTRY + DAY),
              exitPrice: "88000",
              realizedR: "-1",
            }),
          ],
        }),
      ),
    );
    await open("#/chart?run=run-1");

    expect(await screen.findByText(/Pick a trade to load 15m around it/)).toBeTruthy();
    // Nothing is read: a window over the cap is never sent to be refused.
    expect(commands.chartData).not.toHaveBeenCalled();
    // The rows are the run's own trades, and the table says which trades it is showing.
    const table = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(table).getAllByRole("button")).toHaveLength(2);
    expect(screen.getByText("Backtest run run-1 · 15m")).toBeTruthy();

    // Picking one plans the ±500-bar window around its entry, exactly as amendment B
    // does for a trade picked after a read: exactly one bounded chart read.
    fireEvent.click(within(table).getByRole("button", { name: /^Trade 1, long/ }));
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));
    expect(commands.chartData).toHaveBeenCalledWith({
      pair: "BTCUSDT",
      timeframe: "15m",
      fromMs: String(ENTRY - HALF),
      toMs: String(ENTRY + HALF),
      runId: "run-1",
    });
  });
});

describe("a switch to another run (CR3)", () => {
  it("clears the previous run's chart and trades before the new run's context applies", async () => {
    // run-old is an ordinary under-cap 4h leg, drawn with its own trade; run-new is a
    // primary-only 15m run that is over the cap, so it starts by asking for a trade.
    // Both runs carry a trade, at different entries — the rows must never be the other
    // run's, and the chart must never keep the other run's candles.
    vi.mocked(commands.getBacktestRun).mockImplementation((request) =>
      Promise.resolve({
        status: "ok",
        data:
          request.runId === "run-old"
            ? runDto({ runId: "run-old", trades: [tradeRow({})] })
            : runDto({
                runId: "run-new",
                primaryTimeframe: "15m",
                htfTimeframe: null,
                usesHtf: false,
                trades: [
                  tradeRow({
                    entryFillTime: String(EARLIER_ENTRY),
                    exitFillTime: String(EARLIER_ENTRY + DAY),
                  }),
                ],
              }),
      } as never),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ runId: "run-old", series: "htf" }) })),
    );

    await open("#/chart?run=run-old");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
    const before = await screen.findByRole("table", { name: "Trades in the run" });
    expect(within(before).getByText("2025-04-11 00:00 UTC")).toBeTruthy();

    // The fragment names another run while the tab stays mounted.
    window.location.hash = "#/chart?run=run-new";
    fireEvent(window, new HashChangeEvent("hashchange"));

    // The new run's own ask, its own rows — and none of the old run's.
    expect(await screen.findByText(/Pick a trade to load 15m around it/)).toBeTruthy();
    expect(screen.getByText("Backtest run run-new · 15m")).toBeTruthy();
    // The previous run's drawing is gone, not kept under the new run's name.
    expect(h.adapter.setCandles).toHaveBeenCalledTimes(2);
    expect(h.adapter.setCandles).toHaveBeenLastCalledWith([]);
    expect(h.adapter.setOverlays).toHaveBeenLastCalledWith([]);
    expect(h.adapter.setTrades).toHaveBeenLastCalledWith([]);
    expect(h.adapter.showLatest).toHaveBeenCalledTimes(1);
    // The rows are run-new's own stored trades, and the table says so.
    const after = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(after).queryByText("2025-04-11 00:00 UTC")).toBeNull();
    expect(within(after).getByText("2025-03-27 00:00 UTC")).toBeTruthy();
    // The old run's read is not repeated for the new run: it is over the cap.
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });
});

describe("an answer that outlived its run (CR5)", () => {
  it("keeps the new run's not-found refusal when the old run's chart answer lands after it", async () => {
    const oldChart = deferred<unknown>();
    const newRun = deferred<unknown>();
    await switchRunWhileChartPending(oldChart, newRun);

    // The new run is not a run at all: its read refuses with not_found.
    await act(async () => newRun.resolve(failure("no backtest run run-new", "not_found")));
    expect((await screen.findByRole("alert")).textContent).toContain("no backtest run run-new");

    // The old run's chart now succeeds. It was asked for under an identity the fragment
    // no longer names, so it may draw nothing and erase nothing: the refusal stands.
    await act(async () =>
      oldChart.resolve(ok(chartDto({ run: runLayer({ runId: "run-old" }) }))),
    );

    expect(screen.getByRole("alert").textContent).toContain("no backtest run run-new");
    expect(h.adapter.setCandles).not.toHaveBeenCalled();
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("drops the old run's refusal when the new run is a valid over-cap run", async () => {
    const oldChart = deferred<unknown>();
    const newRun = deferred<unknown>();
    await switchRunWhileChartPending(oldChart, newRun);

    // The old run's failure lands while the new run's read is still in flight: it
    // belongs to a run the fragment has left, so nothing is shown for it.
    await act(async () =>
      oldChart.resolve(failure("run-old chart cannot read old snapshot", "not_found")),
    );
    expect(screen.queryByRole("alert")).toBeNull();

    // The new run is a valid primary-only 15m run whose 400-day span is over the cap:
    // it asks for a trade and shows its OWN stored rows.
    await act(async () =>
      newRun.resolve(
        ok(
          runDto({
            runId: "run-new",
            primaryTimeframe: "15m",
            htfTimeframe: null,
            usesHtf: false,
            trades: [
              tradeRow({
                entryFillTime: String(EARLIER_ENTRY),
                exitFillTime: String(EARLIER_ENTRY + DAY),
              }),
            ],
          }),
        ),
      ),
    );

    expect(await screen.findByText(/Pick a trade to load 15m around it/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Backtest run run-new · 15m")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(table).getByText("2025-03-27 00:00 UTC")).toBeTruthy();
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    expect(h.adapter.setCandles).not.toHaveBeenCalled();
  });

  it("keeps a leg switch inside one run's D4 behaviour while a chart read is in flight", async () => {
    const firstRead = deferred<unknown>();
    vi.mocked(commands.chartData).mockReturnValue(firstRead.promise as never);

    await open("#/chart?run=run-1");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));

    // Same run, same fragment: switching to the over-cap 15m leg asks for a trade. It
    // sends no read and clears nothing (D4) — the tab has not even drawn the 4h read.
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    expect(await screen.findByText(/Pick a trade to load 15m around it/)).toBeTruthy();
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    expect(h.adapter.setCandles).not.toHaveBeenCalled();

    // The superseded 4h read answers afterwards: it writes nothing — no window under the
    // 15m chip, no refusal — and the notice it was switched away from stands.
    await act(async () => firstRead.resolve(ok(chartDto({ run: runLayer() }))));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(h.adapter.setCandles).not.toHaveBeenCalled();
    expect(screen.getByText(/Pick a trade to load 15m around it/)).toBeTruthy();
    expect(screen.getByText("Backtest run run-1 · 15m")).toBeTruthy();
  });
});

describe("the plain states", () => {
  it("names the holdout band on the free chart and hatches its bars (r7.s2.w1)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ holdout: { holdoutStartMs: String(ENTRY), barsWithheld: 0 } })),
    );
    await open("#/chart");

    expect(
      await screen.findByText("Holdout — from 2025-04-11 UTC · agents can't test here"),
    ).toBeTruthy();
    await waitFor(() => expect(h.adapter.setHoldout).toHaveBeenLastCalledWith(String(ENTRY)));
  });

  it("names the withheld bars when a run's read was cut at a holdout", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          run: runLayer(),
          holdout: { holdoutStartMs: String(ENTRY), barsWithheld: 12 },
        }),
      ),
    );
    await open("#/chart?run=run-1");

    expect(
      await screen.findByText("Holdout from 2025-04-11 UTC — 12 bars withheld"),
    ).toBeTruthy();
    await waitFor(() => expect(h.adapter.setHoldout).toHaveBeenLastCalledWith(null));
  });

  it("says the window is empty rather than drawing an empty chart", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto({ candles: [] })));
    await open("#/chart");

    expect(
      await screen.findByText("No 4h bars for BTCUSDT in this window."),
    ).toBeTruthy();
    expect(h.adapter.setCandles).not.toHaveBeenCalled();
  });

  it("shows the read's own refusal and draws nothing", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      failure("a window of 21001 candles is over the chart read's 20000-candle cap"),
    );
    await open("#/chart");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("20000-candle cap");
    expect(h.adapter.setCandles).not.toHaveBeenCalled();
    expect(h.adapter.setOverlays).not.toHaveBeenCalled();
  });

  it("says what it is reading while the read is in flight", async () => {
    vi.mocked(commands.chartData).mockReturnValue(new Promise(() => {}));
    await open("#/chart");

    expect(screen.getByText("Loading BTCUSDT 4h…")).toBeTruthy();
    expect(h.adapter.setCandles).not.toHaveBeenCalled();
  });
});

describe("the table copy", () => {
  it("carries the run's trades with their exact strings beside every figure", async () => {
    await open("#/chart?run=run-1");

    const table = await screen.findByRole("table", { name: "Trades in the run" });
    const rows = within(table).getAllByRole("cell");
    const text = rows.map((cell) => cell.textContent).join(" | ");
    expect(text).toContain("long");
    expect(text).toContain("2025-04-11 00:00 UTC");
    expect(text).toContain("90,000.00");
    expect(text).toContain("2025-04-12 00:00 UTC");
    expect(text).toContain("+2.00 R");
    // The server's exact text stays reachable on the element, never only as display
    // text (the `Figure` contract).
    expect(within(table).getByText("+2.00 R").getAttribute("data-exact")).toBe("2");
  });

  it("carries every pivot and pattern event, ghost bar included", async () => {
    await open("#/chart?run=run-1");

    const table = await screen.findByRole("table", { name: "Structure and patterns" });
    const text = within(table)
      .getAllByRole("cell")
      .map((cell) => cell.textContent)
      .join(" | ");
    expect(text).toContain("pivot_low:2-2");
    expect(text).toContain("cdl:engulfing");
    // The ghost's peak bar is data too: an unfilled marker still has to be readable.
    expect(text).toContain("peak (ghost)");
    expect(text).toContain("2025-01-02 00:00 UTC");
    // A pivot's value is a price; a pattern's is the score the read sent, exactly as
    // sent — "100.0000" would read as a price of 100.
    expect(text).toContain("92,796.50");
    expect(text).toContain("100");
    expect(text).not.toContain("100.0000");
  });

  it("carries one row per window bar for the level and line layers, on demand", async () => {
    await open("#/chart?run=run-1");

    const details = await screen.findByText(/Bars, levels and lines/);
    fireEvent.click(details);
    const table = await screen.findByRole("table", { name: "Bars, levels and lines" });
    const text = within(table)
      .getAllByRole("cell")
      .map((cell) => cell.textContent)
      .join(" | ");
    // The warm-up bar draws nothing, so the table says so with the em dash rather
    // than with a zero (PDR-0011).
    expect(text).toContain("—");
    expect(text).toContain("93,460.20");
    expect(text).toContain("90,000.00");
  });
});

describe("Settings → About", () => {
  it("carries the TradingView credit, opening in a new tab and never a same-window navigation", async () => {
    window.location.hash = "#/settings";
    render(<App />);

    expect(
      await screen.findByText(/Charts by TradingView Lightweight Charts™/),
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: "tradingview.com" });
    expect(link.getAttribute("href")).toBe("https://www.tradingview.com/");
    // The app has no opener plugin and no navigation handler of its own: a
    // same-window link would replace the whole app view with tradingview.com.
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    // The app's own version, read from the app — never a literal that goes stale.
    expect(await screen.findByText("PulseTrader 0.1.6")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// The fence over every trade the tab lists (holdout)
// ---------------------------------------------------------------------------

describe("the holdout fence over the tab's trades", () => {
  /** The fence: two days after the first trade's exit, before the second trade. */
  const HOLDOUT = ENTRY + 2 * DAY;
  /** A fenced trade's entry — at or after the fence, so it may never be listed. */
  const FENCED_ENTRY = ENTRY + 3 * DAY;

  /** The run read's own answer: its boundary plus one safe and one fenced trade. */
  function fencedRunDto(over: Partial<BacktestRunDto> = {}): BacktestRunDto {
    return {
      ...runDto({
        primaryTimeframe: "15m",
        htfTimeframe: null,
        usesHtf: false,
        trades: [
          tradeRow({}),
          tradeRow({
            entryFillTime: String(FENCED_ENTRY),
            exitFillTime: String(FENCED_ENTRY + DAY),
          }),
        ],
        ...over,
      }),
      holdoutStartMs: String(HOLDOUT),
    } as unknown as BacktestRunDto;
  }

  it("hides a stored trade that reaches the fence before any chart answer arrives", async () => {
    // The over-cap leg sends no read at all (CR1), so the run read is the ONLY
    // source of these rows: the fence has to be applied there, or it leaks.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(ok(fencedRunDto()));
    await open("#/chart?run=run-1");

    expect(await screen.findByText(/Pick a trade to load 15m around it/)).toBeTruthy();
    expect(commands.chartData).not.toHaveBeenCalled();
    const table = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(table).getAllByRole("button")).toHaveLength(1);
    expect(within(table).getByText("2025-04-11 00:00 UTC")).toBeTruthy();
    expect(within(table).queryByText("2025-04-14 00:00 UTC")).toBeNull();
  });

  it("hides a stored trade that reaches the fence a drawn window brings back", async () => {
    // A window read answers with its own rows, and the tab lists the run's: the
    // fence has to hold for the run's list too, not only the chart answer's.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(ok(fencedRunDto()));
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ trades: [trade({})] }) })),
    );
    await open("#/chart?run=run-1");

    expect(await screen.findByText("Trades in the run")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(table).queryByText("2025-04-14 00:00 UTC")).toBeNull();
    expect(within(table).getByText("2025-04-11 00:00 UTC")).toBeTruthy();
  });

  it("uses the chart answer's own fence when the run read carried none", async () => {    // A freeze opened after the run read: the chart read is the fresher word, and
    // the tab must not keep listing a trade the fence now covers.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          trades: [
            tradeRow({}),
            tradeRow({
              entryFillTime: String(FENCED_ENTRY),
              exitFillTime: String(FENCED_ENTRY + DAY),
            }),
          ],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          holdout: { holdoutStartMs: String(HOLDOUT), barsWithheld: 3 },
          run: runLayer({ trades: [trade({})] }),
        }),
      ),
    );
    await open("#/chart?run=run-1");

    expect(await screen.findByText(/bars withheld/)).toBeTruthy();
    const table = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(table).getAllByRole("button")).toHaveLength(1);
    expect(within(table).queryByText("2025-04-14 00:00 UTC")).toBeNull();
  });

  it("lets a chart answer with no holdout clear the run read's older boundary", async () => {
    // The freeze was closed between the two reads. The chart answer is the fresher
    // word, and a `null` holdout there means no freeze was open at that read — so the
    // tab must not keep hiding a trade the fence no longer covers.
    // A two-leg run whose 4h leg fits in one read, so a chart answer really arrives.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(fencedRunDto({ htfTimeframe: "4h", usesHtf: true })),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ trades: [trade({})] }) })),
    );
    await open("#/chart?run=run-1");

    expect(await screen.findByText(/in the drawn window/)).toBeTruthy();
    const table = screen.getByRole("table", { name: "Trades in the run" });
    expect(within(table).getAllByRole("button")).toHaveLength(2);
    expect(within(table).getByText("2025-04-14 00:00 UTC")).toBeTruthy();
  });

  it("says the holdout withheld the rows when the server sent none (#417)", async () => {
    // The server now withholds every trade that reaches H, so a run whose EVERY
    // trade is withheld arrives with `trades` empty and `withheldTradeCount`
    // naming what was left out. Without that count the tab's own filter sees an
    // empty list it cannot explain and prints "The run recorded no trades." — a
    // sentence about a run that traded, and the exact wrong sentence PDR-0011
    // forbids.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          primaryTimeframe: "15m",
          htfTimeframe: null,
          usesHtf: false,
          holdoutStartMs: String(HOLDOUT),
          withheldTradeCount: 2,
          totalsWithheld: true,
          trades: [],
        }),
      ),
    );
    await open("#/chart?run=run-1");

    const table = await screen.findByRole("table", { name: "Trades in the run" });
    expect(
      within(table).getByText("This run's stored trades reach the holdout and are withheld."),
    ).toBeTruthy();
    expect(within(table).queryByText("The run recorded no trades.")).toBeNull();
  });

  it("still says the run recorded no trades when the server withheld nothing (#417)", async () => {
    // The control: an empty run with no freeze is still an empty run.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          primaryTimeframe: "15m",
          htfTimeframe: null,
          usesHtf: false,
          holdoutStartMs: null,
          withheldTradeCount: 0,
          totalsWithheld: false,
          trades: [],
        }),
      ),
    );
    await open("#/chart?run=run-1");

    const table = await screen.findByRole("table", { name: "Trades in the run" });
    expect(within(table).getByText("The run recorded no trades.")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// The run-wide selector (navigation must never be erased by a window)
// ---------------------------------------------------------------------------

describe("the run-wide trade selector", () => {
  it("keeps a distant run trade selectable after a bounded window is drawn", async () => {
    // The run recorded two trades 15 days apart. The bounded window read returns
    // ONLY the first: the second is not in the window, so it cannot be drawn or
    // centred — it is still the trader's next navigation move.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          trades: [
            tradeRow({}),
            tradeRow({
              entryFillTime: String(EARLIER_ENTRY),
              exitFillTime: String(EARLIER_ENTRY + DAY),
            }),
          ],
        }),
      ),
    );
    vi.mocked(commands.chartData)
      .mockResolvedValueOnce(ok(chartDto({ run: runLayer({ trades: [trade({})] }) })))
      .mockResolvedValue(
        ok(
          chartDto({
            timeframe: "15m",
            candles: [candle(ENTRY - HALF), candle(ENTRY + HALF)],
            run: runLayer({ series: "primary", trades: [trade({})] }),
          }),
        ),
      );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    // The 15m leg is over the cap: the tab asks for a trade, then reads around it.
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    await screen.findByText(/more than one read/);
    const table = await screen.findByRole("table", { name: "Trades in the run" });
    fireEvent.click(within(table).getByRole("button", { name: /^Trade 1, long/ }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(ENTRY - HALF),
        toMs: String(ENTRY + HALF),
        runId: "run-1",
      }),
    );

    // The window holds only the first trade; the distant one is still here, and
    // picking it reads a window around ITS entry rather than scrolling nowhere.
    expect(within(table).getAllByRole("button")).toHaveLength(2);
    fireEvent.click(within(table).getByRole("button", { name: /^Trade 2, long/ }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(EARLIER_ENTRY - HALF),
        toMs: String(EARLIER_ENTRY + HALF),
        runId: "run-1",
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// The selection the tab is drawing (a free choice must not be lost)
// ---------------------------------------------------------------------------

/** Pick a free pair from the pair chip's list (r7.s2.w3), the way the trader does. */
async function pickPair(pair: string) {
  fireEvent.click(await screen.findByRole("button", { name: /^Pair: / }));
  const list = screen.getByRole("dialog", { name: "Pairs" });
  fireEvent.click(within(list).getByRole("button", { name: new RegExp(`^${pair}`) }));
}

describe("the selection the tab owns", () => {
  it("draws a free pair and timeframe chosen after the fragment's run read refused", async () => {
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      failure("no backtest run gone", "not_found") as never,
    );
    const free = chartDto({ candles: [candle(FIRST), candle(FIRST + 4 * 3_600_000)] });
    vi.mocked(commands.chartData).mockResolvedValue(ok(free));
    await open("#/chart?run=gone");

    // The refusal is shown, the free controls are the only controls, and the trader
    // picks one: the tab must draw what it just read.
    expect(await screen.findByText(/no backtest run gone/)).toBeTruthy();
    await pickPair("ETHUSDT");
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "ETHUSDT",
        timeframe: "4h",
        fromMs: null,
        toMs: null,
        runId: null,
      }),
    );
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenLastCalledWith(free.candles));
  });

  it("keeps a free choice made while the run read is still in flight", async () => {
    const runRead = deferred<unknown>();
    vi.mocked(commands.getBacktestRun).mockReturnValue(runRead.promise as never);
    const free = chartDto({ candles: [candle(FIRST), candle(FIRST + 4 * 3_600_000)] });
    vi.mocked(commands.chartData).mockResolvedValue(ok(free));
    await open("#/chart?run=run-1");

    await pickPair("SOLUSDT");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenLastCalledWith(free.candles));

    // The run read lands afterwards: it must write nothing for this chart, and the
    // free controls must stay the trader's.
    await act(async () => runRead.resolve(ok(runDto())));
    expect(screen.getByText("Free chart")).toBeTruthy();
    expect(screen.queryByText(/Backtest run run-1/)).toBeNull();
    expect(h.adapter.setCandles).toHaveBeenLastCalledWith(free.candles);
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("keeps the free chart when the in-flight run read refuses afterwards", async () => {
    const runRead = deferred<unknown>();
    vi.mocked(commands.getBacktestRun).mockReturnValue(runRead.promise as never);
    const free = chartDto({ candles: [candle(FIRST), candle(FIRST + 4 * 3_600_000)] });
    vi.mocked(commands.chartData).mockResolvedValue(ok(free));
    await open("#/chart?run=run-1");

    await pickPair("XRPUSDT");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenLastCalledWith(free.candles));

    await act(async () => runRead.resolve(failure("no backtest run run-1", "not_found")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Free chart")).toBeTruthy();
    expect(h.adapter.setCandles).toHaveBeenLastCalledWith(free.candles);
  });
});

// ---------------------------------------------------------------------------
// Centring: the containing bar, and the clamped window's anchor
// ---------------------------------------------------------------------------

describe("centring on the trade under the pointer", () => {
  it("centres a fill inside the final loaded bar without another read", async () => {
    // The last loaded bar is ENTRY's bar; the fill happens INSIDE it, after its open.
    // The marker is drawn on that bar (CR4), so the click centres rather than reading.
    const fill = String(ENTRY + TF_MS_15M / 2);
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          primaryTimeframe: "15m",
          htfTimeframe: null,
          usesHtf: false,
          firstOpenTimeMs: String(ENTRY - TF_MS_15M),
          lastCloseTimeMs: String(ENTRY + TF_MS_15M - 1),
          trades: [tradeRow({ entryFillTime: fill, exitFillTime: String(ENTRY + DAY) })],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          timeframe: "15m",
          candles: [candle(ENTRY - TF_MS_15M), candle(ENTRY)],
          run: runLayer({
            series: "primary",
            trades: [trade({ entryTime: fill, exitTime: String(ENTRY + DAY) })],
          }),
        }),
      ),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));
    await waitFor(() => expect(h.adapter.centerOn).toHaveBeenCalledWith(fill));
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("centres a clamped window on the trade the trader picked", async () => {
    // The trade entered one bar after the run's first, so its window is clamped to
    // the run's start: fitting the whole window would leave the marker at the edge.
    const entry = FIRST + TF_MS_15M;
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          primaryTimeframe: "15m",
          htfTimeframe: null,
          usesHtf: false,
          trades: [tradeRow({ entryFillTime: String(entry), exitFillTime: String(entry + DAY) })],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          timeframe: "15m",
          candles: [candle(FIRST), candle(entry + HALF)],
          run: runLayer({ series: "primary" }),
        }),
      ),
    );
    await open("#/chart?run=run-1");
    await screen.findByText(/Pick a trade to load 15m around it/);

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(FIRST),
        toMs: String(entry + HALF),
        runId: "run-1",
      }),
    );
    await waitFor(() => expect(h.adapter.centerOn).toHaveBeenCalledWith(String(entry)));
  });

  it("names a trade no window on this leg can draw instead of re-reading it", async () => {
    // The 4h leg fits one read, so the tab asks for the run's own span — the widest
    // window this leg can make. Its answer stops before the trade's own candle (the run's
    // last 4h candle had not closed by its last 15m bar), so no narrower window holds
    // that bar and asking again can only repeat the answer.
    const entry = FIRST + 10 * DAY;
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          trades: [
            tradeRow({ entryFillTime: String(entry), exitFillTime: String(entry + DAY) }),
          ],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          candles: [candle(FIRST), candle(FIRST + 4 * TF_MS_4H)],
          run: runLayer({ trades: [] }),
        }),
      ),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    expect(commands.chartData).toHaveBeenCalledTimes(1);
    await screen.findByText("The trade's entry is not drawn in this 4h window.");
  });

  it("does not repeat the read for a trade the window it asked for cannot hold", async () => {
    // A leg over the cap reads a bounded window around the trade the trader picks. When
    // that window answers without the trade's bar, the same row's next click asks the
    // very same question: it is named, not read a third time.
    const entry = FIRST + 100 * DAY;
    const windows = [candle(FIRST), candle(FIRST + TF_MS_4H)];
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          lastCloseTimeMs: String(FIRST + 4_000 * DAY),
          trades: [
            tradeRow({ entryFillTime: String(entry), exitFillTime: String(entry + DAY) }),
          ],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ candles: windows, run: runLayer({ trades: [] }) })),
    );
    await open("#/chart?run=run-1");
    await screen.findByText(/Pick a trade to load 4h around it/);

    const row = await screen.findByRole("button", { name: /^Trade 1, long/ });
    fireEvent.click(row);
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "4h",
        fromMs: String(entry - HALF_4H),
        toMs: String(entry + HALF_4H),
        runId: "run-1",
      }),
    );
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenLastCalledWith(windows));

    // That window has been read and does not hold the bar, so the row's next click asks
    // the very same question: it is named, and no further read goes out — not then, and
    // not on the click after that either.
    fireEvent.click(row);
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    await screen.findByText("The trade's entry is not drawn in this 4h window.");

    fireEvent.click(row);
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("names the window, not a cause, when the run starts inside the candle holding the entry", async () => {
    // A fold whose own window starts INSIDE an H4 period: the candle that holds its first
    // bars opened before that window, so the read never asks for it and the returned bars
    // start at the NEXT H4 open. The bar is missing for a reason that has nothing to do
    // with the run's end — the candle closed hours after the fold began — so the note must
    // name the window and assert no cause at all.
    const entry = FIRST + TF_MS_15M;
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          firstOpenTimeMs: String(entry),
          lastCloseTimeMs: String(FIRST + 30 * DAY),
          trades: [
            tradeRow({ entryFillTime: String(entry), exitFillTime: String(entry + DAY) }),
          ],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          candles: [candle(FIRST + TF_MS_4H), candle(FIRST + 2 * TF_MS_4H)],
          run: runLayer({ trades: [] }),
        }),
      ),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    // The bar is named, no further read goes out, and no cause is claimed.
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    await screen.findByText("The trade's entry is not drawn in this 4h window.");
    expect(screen.queryByText(/had not closed by the run's last/)).toBeNull();
  });

  it("still reads a window for an ordinary trade the drawn window does not hold", async () => {
    // A preservation guard on the same leg (it passes on de919fc too): a far-away trade
    // is off-window, not undrawable, so its click reads a window at its OWN anchor. The
    // run-wide selector must keep working.
    const near = FIRST + 100 * DAY;
    const far = FIRST + 2_000 * DAY;
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          lastCloseTimeMs: String(FIRST + 4_000 * DAY),
          trades: [
            tradeRow({ entryFillTime: String(near), exitFillTime: String(near + DAY) }),
            tradeRow({ entryFillTime: String(far), exitFillTime: String(far + DAY) }),
          ],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          candles: [candle(near), candle(near + TF_MS_4H)],
          run: runLayer({ trades: [] }),
        }),
      ),
    );
    await open("#/chart?run=run-1");
    await screen.findByText(/Pick a trade to load 4h around it/);

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));
    await waitFor(() =>
      expect(h.adapter.setCandles).toHaveBeenLastCalledWith([
        candle(near),
        candle(near + TF_MS_4H),
      ]),
    );

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 2, long/ }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "4h",
        fromMs: String(far - HALF_4H),
        toMs: String(far + HALF_4H),
        runId: "run-1",
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// The example-trade marks (r5.s3.w3)
// ---------------------------------------------------------------------------

/** The candle click the screen registered with the adapter, so a case can fire one.
 *  The adapter is mocked; this is the seam the screen's own arm → click → write path
 *  runs through. */
function fireCandleClick(openTime: string) {
  const handler = h.adapter.onCandleClick.mock.calls.at(-1)?.[0] as
    | ((openTime: string) => void)
    | undefined;
  expect(handler, "the screen never subscribed a candle click").toBeDefined();
  handler?.(openTime);
}

/** Arm "Mark example" with a setup label, the way the trader does. */
async function arm(setup = "support-rejection longs", side?: "Long" | "Short") {
  const toggle = await screen.findByRole("button", { name: "Mark example" });
  if (toggle.getAttribute("aria-pressed") !== "true") fireEvent.click(toggle);
  if (side !== undefined) fireEvent.click(await screen.findByRole("button", { name: side }));
  fireEvent.change(await screen.findByLabelText(/Setup label/i), {
    target: { value: setup },
  });
}

describe("the marks read", () => {
  // These cases are about the marks, so the chart behind them is the FREE chart the
  // standing mock does not answer: a case that opened `#/chart` while `chartData`
  // answered with a run's layer would have its answer rejected by the drawn-answer gate,
  // and the tab would draw no leg at all.
  beforeEach(() => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
  });

  it("reads the marks for the pair on screen, with no timeframe filter", async () => {
    await open("#/chart");
    await waitFor(() =>
      expect(commands.listMarks).toHaveBeenCalledWith({ pair: "BTCUSDT" }),
    );
  });

  it("draws the on-screen timeframe's marks and leaves the others off the chart", async () => {
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(
        markList({
          marks: [
            mark({ markId: "m-4h", timeframe: "4h" }),
            mark({ markId: "m-15m", timeframe: "15m", barTime: String(FIRST + TF_MS_15M) }),
          ],
        }),
      ),
    );
    await open("#/chart");
    await waitFor(() =>
      expect(h.adapter.setMarks).toHaveBeenLastCalledWith([mark({ markId: "m-4h" })]),
    );
  });

  it("says plainly how many marks live on another timeframe", async () => {
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(
        markList({
          marks: [
            mark({ markId: "m-4h", timeframe: "4h" }),
            mark({ markId: "m-15a", timeframe: "15m" }),
            mark({ markId: "m-15b", timeframe: "15m" }),
          ],
        }),
      ),
    );
    await open("#/chart");
    await expect(screen.findByText("2 marks on 15m")).resolves.toBeTruthy();
  });

  it("says plainly how many marks the holdout hid", async () => {
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(
        markList({
          hiddenByHoldout: { holdoutStartMs: String(FIRST + 50 * DAY), count: 1 },
        }),
      ),
    );
    await open("#/chart");
    await expect(
      screen.findByText("1 mark hidden: inside the holdout"),
    ).resolves.toBeTruthy();
  });

  it("says the marks are loading, then says there are none yet", async () => {
    const pending = deferred<unknown>();
    vi.mocked(commands.listMarks).mockReturnValue(pending.promise as never);
    await open("#/chart");
    await expect(screen.findByText("Loading example marks…")).resolves.toBeTruthy();

    await act(async () => {
      pending.resolve(ok(markList()));
    });
    await expect(
      screen.findByText('No example marks yet — arm "Mark example", then click a candle.'),
    ).resolves.toBeTruthy();
  });

  it("shows a failed marks read plainly, never as an empty list", async () => {
    vi.mocked(commands.listMarks).mockResolvedValue(failure("the store is unreadable", "data"));
    await open("#/chart");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("the store is unreadable");
    expect(screen.queryByText(/No example marks yet/)).toBeNull();
  });
});

describe("marking a candle", () => {
  // The free chart, for the same reason as the marks-read cases above.
  beforeEach(() => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
  });

  it("writes the mark on the clicked candle, naming the pair and timeframe on screen", async () => {
    vi.mocked(commands.writeMark).mockResolvedValue(ok(mark()));
    await open("#/chart");
    await arm("breakout retest", "Long");
    await act(async () => fireCandleClick(String(FIRST + TF_MS_4H)));

    expect(commands.writeMark).toHaveBeenCalledWith({
      pair: "BTCUSDT",
      timeframe: "4h",
      barTime: String(FIRST + TF_MS_4H),
      side: "long",
      setup: "breakout retest",
      note: null,
    });
  });

  it("writes ONE mark when two clicks land in the same render pass", async () => {
    // The write is left in flight, so the second click lands before the first settles.
    // `form.submitting` reaches the click handler's ref only after a render, so both
    // clicks observe the old `false` — the handler's own synchronous guard is what
    // refuses the second one. A mark is immutable, so a duplicate would stand until
    // the trader withdrew it by hand (CR3).
    const pending = deferred<unknown>();
    vi.mocked(commands.writeMark).mockReturnValue(pending.promise as never);
    await open("#/chart");
    await arm("breakout retest", "Long");
    await act(async () => {
      fireCandleClick(String(FIRST + TF_MS_4H));
      fireCandleClick(String(FIRST + TF_MS_4H));
    });

    expect(commands.writeMark).toHaveBeenCalledTimes(1);

    // Once the write settles, the next click writes again.
    await act(async () => {
      pending.resolve(ok(mark()));
    });
    vi.mocked(commands.writeMark).mockResolvedValue(ok(mark()));
    await act(async () => fireCandleClick(String(FIRST + TF_MS_4H)));
    expect(commands.writeMark).toHaveBeenCalledTimes(2);
  });

  it("sends no write at all while the control is disarmed", async () => {
    await open("#/chart");
    await screen.findByText('No example marks yet — arm "Mark example", then click a candle.');
    await act(async () => fireCandleClick(String(FIRST)));
    expect(commands.writeMark).not.toHaveBeenCalled();
  });

  it("refuses a blank setup label locally, naming the field and sending no write", async () => {
    await open("#/chart");
    fireEvent.click(await screen.findByRole("button", { name: /Mark example/ }));
    await act(async () => fireCandleClick(String(FIRST)));
    expect(commands.writeMark).not.toHaveBeenCalled();
    await expect(
      screen.findByText("Type a setup label before marking a candle."),
    ).resolves.toBeTruthy();
  });

  it("shows the new mark in the table and on the chart without a reload", async () => {
    const written = mark({ markId: "m-new", setup: "breakout retest" });
    // The tab re-reads the list after a write (Approach 3), so the mock models the
    // server's NEW state: the mark is there from the second call on. The trader never
    // reloads anything.
    vi.mocked(commands.listMarks)
      .mockResolvedValueOnce(ok(markList()))
      .mockResolvedValue(ok(markList({ marks: [written] })));
    vi.mocked(commands.writeMark).mockResolvedValue(ok(written));
    await open("#/chart");
    await arm("breakout retest");
    await act(async () => fireCandleClick(String(FIRST)));

    await expect(screen.findByText("breakout retest")).resolves.toBeTruthy();
    await waitFor(() =>
      expect(h.adapter.setMarks).toHaveBeenLastCalledWith([written]),
    );
  });

  it("shows a holdout refusal in plain words, with the date, and adds no mark", async () => {
    // The fence crosses the bus as its own code, `holdout` (#427).
    const holdoutMs = FIRST + 50 * DAY;
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(markList({ hiddenByHoldout: { holdoutStartMs: String(holdoutMs), count: 0 } })),
    );
    vi.mocked(commands.writeMark).mockResolvedValue(
      failure(
        "the holdout freeze refuses this run on BTCUSDT: `barTime` reaches into the holdout, which starts at 2025-02-20T00:00:00Z",
        "holdout",
      ),
    );
    await open("#/chart");
    await arm();
    await act(async () => fireCandleClick(String(FIRST + 60 * DAY)));

    const alert = await screen.findByRole("alert");
    // `dateUtc` is the app's ONE date spelling and carries its UTC suffix, exactly as the
    // holdout note above the table does; the sentence uses it, not a bare date.
    expect(alert.textContent).toContain(
      "This candle is inside the holdout from 2025-02-20 UTC; marks there are refused for every writer",
    );
    expect(screen.queryAllByRole("row")).toHaveLength(1);
  });

  it("shows the server's own words when the freeze opened after the tab's last read", async () => {
    // The fence's start is a fact this tab learns from a read, and a freeze can open
    // between that read and a write. Then the tab cannot name the date, and it must not
    // invent one: the server's message — which names it itself — is what the trader reads.
    vi.mocked(commands.listMarks).mockResolvedValue(ok(markList()));
    vi.mocked(commands.writeMark).mockResolvedValue(
      failure(
        "the holdout freeze refuses this run on BTCUSDT: `barTime` reaches into the holdout, which starts at 2025-10-10T00:00:00Z",
        "holdout",
      ),
    );
    await open("#/chart");
    await arm();
    await act(async () => fireCandleClick(String(FIRST + 60 * DAY)));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("starts at 2025-10-10T00:00:00Z");
    expect(alert.textContent).not.toContain("This candle is inside the holdout from");
  });

  it("shows a field refusal's own words at a bar inside the holdout (#427)", async () => {
    // The fence is not the only refusal at a bar inside the holdout: field parsing comes
    // first, so a bad setup label there is a `validation` refusal, and the tab must show its
    // own message rather than the fence's sentence.
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(markList({ hiddenByHoldout: { holdoutStartMs: String(FIRST + 50 * DAY), count: 0 } })),
    );
    vi.mocked(commands.writeMark).mockResolvedValue(
      failure("setup: setup must not carry a control character", "validation"),
    );
    await open("#/chart");
    await arm();
    await act(async () => fireCandleClick(String(FIRST + 60 * DAY)));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("setup: setup must not carry a control character");
    expect(alert.textContent).not.toContain("This candle is inside the holdout from");
  });

  it("names the time, the pair and the timeframe when no candle opens there", async () => {
    vi.mocked(commands.writeMark).mockResolvedValue(
      failure("no BTCUSDT 4h candle opens at 1735776000000 ms in the HEAD snapshot"),
    );
    await open("#/chart");
    await arm();
    await act(async () => fireCandleClick(String(FIRST + 3 * TF_MS_4H)));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("no BTCUSDT 4h candle opens at 1735776000000 ms");
  });
});

describe("the marks table", () => {
  const TRADER_MARK = mark({
    markId: "m-trader",
    setup: "support-rejection longs",
    note: "third touch",
    writer: { kind: "trader", name: "Alice", selfReported: false },
  });
  const AGENT_MARK = mark({
    markId: "m-agent",
    timeframe: "4h",
    barTime: String(FIRST + TF_MS_4H),
    side: "short",
    setup: "failed breakout",
    writer: { kind: "agent", name: "claude-code", selfReported: true },
  });

  beforeEach(() => {
    // The free chart: these cases are about the table, and the standing mock's run
    // answer would be rejected by the drawn-answer gate for a free read.
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(markList({ marks: [TRADER_MARK, AGENT_MARK] })),
    );
  });

  it("names a trader's writer by the app token's label, and an agent's as self-reported", async () => {
    await open("#/chart");
    await expect(screen.findByText("trader · Alice")).resolves.toBeTruthy();
    await expect(
      screen.findByText("agent · claude-code (self-reported)"),
    ).resolves.toBeTruthy();
  });

  it("lists each mark's time, side, setup and note", async () => {
    await open("#/chart");
    const table = await screen.findByRole("table", { name: /Example marks/ });
    const rows = within(table).getAllByRole("row");
    // The header plus one row per mark.
    expect(rows).toHaveLength(3);
    expect(within(table).getByText("support-rejection longs")).toBeTruthy();
    expect(within(table).getByText("third touch")).toBeTruthy();
    expect(within(table).getByText("failed breakout")).toBeTruthy();
  });

  it("centres the chart on a mark whose row the trader clicks", async () => {
    await open("#/chart");
    await screen.findByText("support-rejection longs");
    fireEvent.click(
      await screen.findByRole("button", { name: /^Mark 1, long,/ }),
    );
    expect(h.adapter.centerOn).toHaveBeenCalledWith(String(FIRST));
  });

  it("reads the window around a mark whose bar is outside the drawn window (#567)", async () => {
    const early = chartDto({ candles: [candle(FIRST), candle(FIRST + TF_MS_4H)] });
    vi.mocked(commands.chartData)
      .mockResolvedValueOnce(ok(early))
      .mockResolvedValue(ok(chartDto({ candles: [candle(ENTRY), candle(ENTRY + TF_MS_4H)] })));
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(markList({ marks: [TRADER_MARK, mark({ markId: "m-far", barTime: String(ENTRY) })] })),
    );
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    // The first mark's bar is drawn: centre on it, and read nothing.
    fireEvent.click(await screen.findByRole("button", { name: /^Mark 1, long,/ }));
    expect(h.adapter.centerOn).toHaveBeenCalledWith(String(FIRST));
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    h.adapter.centerOn.mockClear();

    // The second mark's bar is not: read the window around it, then centre on it.
    fireEvent.click(screen.getByRole("button", { name: /^Mark 2, long,/ }));

    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(2));
    expect(commands.chartData).toHaveBeenLastCalledWith({
      pair: "BTCUSDT",
      timeframe: "4h",
      fromMs: String(ENTRY - HALF_4H),
      toMs: String(ENTRY + HALF_4H),
      runId: null,
    });
    await waitFor(() => expect(h.adapter.centerOn).toHaveBeenCalledWith(String(ENTRY)));
  });

  it("refuses a mark inside a run's holdout with the go-to sentence, and reads nothing (#567)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          run: runLayer(),
          candles: [candle(FIRST), candle(FIRST + TF_MS_4H)],
          holdout: { holdoutStartMs: "1736985600000", barsWithheld: 3 },
        }),
      ),
    );
    vi.mocked(commands.listMarks).mockResolvedValue(
      ok(markList({ marks: [mark({ barTime: String(ENTRY) })] })),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Mark 1, long,/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "That date is inside the holdout from 2025-01-16 UTC; the chart withholds it.",
    );
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    expect(h.adapter.centerOn).not.toHaveBeenCalled();
  });

  it("reads nothing from a mark or a typed date when the selected run's read failed, and keeps its error (#567)", async () => {
    vi.mocked(commands.getBacktestRun).mockResolvedValue(failure("no run run-9", "not_found"));
    vi.mocked(commands.listMarks).mockResolvedValue(ok(markList({ marks: [TRADER_MARK] })));
    await open("#/chart?run=run-9");
    await screen.findByText("no run run-9 (not_found)");

    fireEvent.click(await screen.findByRole("button", { name: /^Mark 1, long,/ }));
    expect(commands.chartData).not.toHaveBeenCalled();
    goTo("2025-02-01");
    expect(commands.chartData).not.toHaveBeenCalled();

    // The run's error is the only message: no Go to note beside it.
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["no run run-9 (not_found)"]);
  });

  it("does not move the leg switch's anchor on a click on a drawn mark (#567)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto({ run: runLayer() })));
    vi.mocked(commands.listMarks).mockResolvedValue(ok(markList({ marks: [TRADER_MARK] })));
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Mark 1, long,/ }));
    expect(h.adapter.centerOn).toHaveBeenCalledWith(String(FIRST));

    // Only the go-to path sets the anchor: the over-cap leg still waits for a trade, and reads nothing.
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    await screen.findByText(/Pick a trade to load 15m around it, or go to a date\./);
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("labels the table and the controls Reference — not an order", async () => {
    await open("#/chart");
    const table = await screen.findByRole("table", { name: /Example marks/ });
    expect(table.textContent).toContain("Reference — not an order");
    fireEvent.click(await screen.findByRole("button", { name: "Mark example" }));
    expect(document.querySelector(".markbar .mb-ref")?.textContent).toBe("Reference — not an order");
  });

  it("withdraws a mark: the row and the layer both lose it", async () => {
    // The re-read after the withdraw answers with the withdrawn mark gone, as the
    // server's own list would (a withdrawn mark is hidden by the read).
    vi.mocked(commands.listMarks)
      .mockResolvedValueOnce(ok(markList({ marks: [TRADER_MARK, AGENT_MARK] })))
      .mockResolvedValue(ok(markList({ marks: [TRADER_MARK] })));
    vi.mocked(commands.withdrawMark).mockResolvedValue(ok(AGENT_MARK));
    await open("#/chart");
    await screen.findByText("failed breakout");
    fireEvent.click(await screen.findByRole("button", { name: /Withdraw mark 2/ }));

    await waitFor(() =>
      expect(commands.withdrawMark).toHaveBeenCalledWith({ markId: "m-agent" }),
    );
    await waitFor(() => expect(screen.queryByText("failed breakout")).toBeNull());
    await waitFor(() =>
      expect(h.adapter.setMarks).toHaveBeenLastCalledWith([TRADER_MARK]),
    );
  });

  it("shows a refused withdraw's reason", async () => {
    vi.mocked(commands.withdrawMark).mockResolvedValue(
      failure("no example mark with id m-agent exists", "not_found"),
    );
    await open("#/chart");
    await screen.findByText("failed breakout");
    fireEvent.click(await screen.findByRole("button", { name: /Withdraw mark 2/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("no example mark with id m-agent exists");
    expect(screen.getByText("failed breakout")).toBeTruthy();
  });

  it("shows the marks and the run's trades together", async () => {
    // This one DOES open a run, so the chart answers with that run's own layer.
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ trades: [trade({})] }) })),
    );
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ trades: [tradeRow()] })),
    );
    await open("#/chart?run=run-1");
    await expect(screen.findByText("support-rejection longs")).resolves.toBeTruthy();
    await expect(screen.findByText("Trades in the run")).resolves.toBeTruthy();
    await waitFor(() => expect(h.adapter.setMarks).toHaveBeenCalled());
    expect(h.adapter.setTrades).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Go to a date, and zoom (r6.s4.w3)
// ---------------------------------------------------------------------------

/** Open Go to date when it is shut, type `text` into the Go to (UTC) field and press Go. */
function goTo(text: string) {
  if (screen.queryByLabelText("Go to (UTC)") === null) fireEvent.click(screen.getByRole("button", { name: "Go to date" }));
  fireEvent.change(screen.getByLabelText("Go to (UTC)"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
}

describe("going to a date (r6.s4.w3)", () => {
  it("goes to a typed UTC date on the free chart through a window around it", async () => {
    // The mount read (4h), then the 15m leg the trader picks, then the date.
    // The 15m answer holds 2025 bars only, so the 2024 date is not in the drawn window.
    vi.mocked(commands.chartData)
      .mockResolvedValueOnce(ok(chartDto()))
      .mockResolvedValue(ok(chartDto({ timeframe: "15m" })));
    await open("#/chart");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "15m" }));
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(2));
    // Draw 4h, clear for the read, draw 15m.
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(3));

    // 2024-06-01 12:00Z is 1717243200000; ±500 15m bars is the window the server is asked for.
    goTo("2024-06-01 12:00");

    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: "1716793200000",
        toMs: "1717693200000",
        runId: null,
      }),
    );
    await waitFor(() => expect(h.adapter.centerOn).toHaveBeenCalledWith("1717243200000"));
  });

  it("centres on a date the drawn window already holds, with no read", async () => {
    // The fixture's two bars are the run's own first and last, so 2025-02-01 is inside.
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    goTo("2025-02-01");

    await waitFor(() =>
      expect(h.adapter.centerOn).toHaveBeenCalledWith(String(Date.UTC(2025, 1, 1))),
    );
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("goes to a date inside the holdout on the free chart, which draws it (r7.s2.w1)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ holdout: { holdoutStartMs: "1736985600000", barsWithheld: 0 } })),
    );
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    goTo("2025-01-16");

    await waitFor(() => expect(h.adapter.centerOn).toHaveBeenCalledWith("1736985600000"));
    expect(screen.queryByText(/inside the holdout/)).toBeNull();
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("refuses a date at or after the holdout start on a run's chart, before any read", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          run: runLayer(),
          holdout: { holdoutStartMs: "1736985600000", barsWithheld: 3 },
        }),
      ),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    goTo("2025-01-16");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "That date is inside the holdout from 2025-01-16 UTC; the chart withholds it.",
    );
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    expect(h.adapter.centerOn).not.toHaveBeenCalled();
  });

  it("refuses a date it cannot read, naming the format", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    goTo("2025-13-01");

    expect(
      await screen.findByText("Type a UTC date as YYYY-MM-DD or YYYY-MM-DD HH:mm."),
    ).toBeTruthy();
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("says to wait while the first chart read has not answered", async () => {
    const pending = deferred<unknown>();
    vi.mocked(commands.chartData).mockReturnValue(pending.promise as never);
    await open("#/chart");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));

    goTo("2025-02-01");

    expect(
      await screen.findByText("The chart has not loaded yet; go to a date once it has."),
    ).toBeTruthy();
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("loads a run's over-cap leg around a date, ending the wait for a trade", async () => {
    await open("#/chart?run=run-1");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    await screen.findByText(/Pick a trade to load 15m around it, or go to a date\./);

    // ENTRY is 2025-04-11T00:00Z, typed as a date.
    goTo("2025-04-11");

    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(ENTRY - HALF),
        toMs: String(ENTRY + HALF),
        runId: "run-1",
      }),
    );
    await waitFor(() => expect(screen.queryByText(/Pick a trade to load/)).toBeNull());
  });

  it("refuses a date outside the run", async () => {
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    goTo("2024-12-01");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "That date is outside this run (2025-01-01 00:00 UTC to 2026-02-05 00:00 UTC).",
    );
    expect(commands.chartData).toHaveBeenCalledTimes(1);
    expect(h.adapter.centerOn).not.toHaveBeenCalled();
  });

  it("refuses a date after the run's last bar", async () => {
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    goTo("2026-03-01");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "That date is outside this run (2025-01-01 00:00 UTC to 2026-02-05 00:00 UTC).",
    );
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("says no bar is drawn when the run's whole leg is drawn and does not hold the date", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ candles: [candle(FIRST), candle(FIRST + TF_MS_4H)], run: runLayer() })),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    goTo("2025-06-01");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("No 4h bar at 2025-06-01 00:00 UTC is drawn in this run's window.");
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });
});

describe("going to a date after a run switch (#566)", () => {
  /** 2025-01-16: run-1's holdout start, as its chart answer carries it. */
  const OLD_HOLDOUT = "1736985600000";
  /** run-2's own, later holdout start (2025-07-20). */
  const NEW_HOLDOUT = String(FIRST + 200 * DAY);

  /** Draw run-1, whose chart answer carries `OLD_HOLDOUT`, then deep-link to run-2, which opens on a 15m leg
   *  over the bar cap: it waits for a trade, so no chart read of run-2's has answered. */
  async function switchToRunNeedingATrade() {
    vi.mocked(commands.getBacktestRun)
      .mockResolvedValueOnce(ok(runDto({ holdoutStartMs: OLD_HOLDOUT })))
      .mockResolvedValue(ok(runDto({ runId: "run-2", usesHtf: false, holdoutStartMs: NEW_HOLDOUT })));
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer(), holdout: { holdoutStartMs: OLD_HOLDOUT, barsWithheld: 3 } })),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    window.location.hash = "#/chart?run=run-2";
    fireEvent(window, new HashChangeEvent("hashchange"));
    await screen.findByText(/Pick a trade to load 15m around it, or go to a date\./);
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  }

  it("does not refuse a date the new run allows with the old run's holdout (#566)", async () => {
    await switchToRunNeedingATrade();

    // ENTRY (2025-04-11) lies between the two holdout starts.
    goTo("2025-04-11");

    expect(screen.queryByText(/inside the holdout/)).toBeNull();
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(ENTRY - HALF),
        toMs: String(ENTRY + HALF),
        runId: "run-2",
      }),
    );
  });

  it("refuses from the new run's own holdout start until its first chart answer (#566)", async () => {
    await switchToRunNeedingATrade();

    goTo("2025-08-01");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "That date is inside the holdout from 2025-07-20 UTC; the chart withholds it.",
    );
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("drops run-1's holdout start at the switch itself, before any new answer (#566)", async () => {
    const pending = deferred<unknown>();
    vi.mocked(commands.getBacktestRun)
      .mockResolvedValueOnce(ok(runDto({ holdoutStartMs: OLD_HOLDOUT })))
      .mockReturnValue(deferred<unknown>().promise as never);
    vi.mocked(commands.chartData)
      .mockResolvedValueOnce(
        ok(chartDto({ run: runLayer(), holdout: { holdoutStartMs: OLD_HOLDOUT, barsWithheld: 3 } })),
      )
      .mockReturnValue(pending.promise as never);
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    // run-2's own read has not answered: ENTRY, past run-1's holdout start, is not refused with it.
    window.location.hash = "#/chart?run=run-2";
    fireEvent(window, new HashChangeEvent("hashchange"));
    await screen.findByText("Loading backtest run run-2…");
    goTo("2025-04-11");
    expect(screen.queryByText(/inside the holdout/)).toBeNull();
    expect(screen.getByText("The chart has not loaded yet; go to a date once it has.")).toBeTruthy();
    expect(commands.chartData).toHaveBeenCalledTimes(1);

    // Then no run at all, the free chart's read still out: with run-1's answer forgotten, Go to date waits.
    window.location.hash = "#/chart";
    fireEvent(window, new HashChangeEvent("hashchange"));
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(2));
    goTo("2025-04-11");
    expect(screen.getByText("The chart has not loaded yet; go to a date once it has.")).toBeTruthy();
    expect(commands.chartData).toHaveBeenCalledTimes(2);
  });
});

describe("zooming (r6.s4.w3)", () => {
  it("zooms with the + and - keys", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(window, { key: "+" });
    expect(h.adapter.zoom).toHaveBeenLastCalledWith("in");
    fireEvent.keyDown(window, { key: "=" });
    expect(h.adapter.zoom).toHaveBeenLastCalledWith("in");
    fireEvent.keyDown(window, { key: "-" });
    expect(h.adapter.zoom).toHaveBeenLastCalledWith("out");
    fireEvent.keyDown(window, { key: "_" });
    expect(h.adapter.zoom).toHaveBeenLastCalledWith("out");
    expect(h.adapter.zoom).toHaveBeenCalledTimes(4);

    // A shortcut chord is the browser's, never the chart's.
    fireEvent.keyDown(window, { key: "+", ctrlKey: true });
    fireEvent.keyDown(window, { key: "-", metaKey: true });
    fireEvent.keyDown(window, { key: "-", altKey: true });
    expect(h.adapter.zoom).toHaveBeenCalledTimes(4);
  });

  it("does not zoom on + or - typed into a field", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Go to date" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark example" }));
    fireEvent.keyDown(screen.getByLabelText("Go to (UTC)"), { key: "+" });
    fireEvent.keyDown(screen.getByLabelText("Setup label"), { key: "-" });

    expect(h.adapter.zoom).not.toHaveBeenCalled();
  });

  it("does not zoom on + or - typed into a textarea, a select or an editable region", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const inner = document.createElement("span");
    editable.append(inner);
    const blank = document.createElement("div");
    blank.setAttribute("contenteditable", "");
    const plain = document.createElement("div");
    document.body.append(textarea, select, editable, blank, plain);

    fireEvent.keyDown(textarea, { key: "+" });
    fireEvent.keyDown(select, { key: "+" });
    fireEvent.keyDown(inner, { key: "+" });
    fireEvent.keyDown(blank, { key: "+" });
    expect(h.adapter.zoom).not.toHaveBeenCalled();

    fireEvent.keyDown(plain, { key: "+" });
    expect(h.adapter.zoom).toHaveBeenCalledTimes(1);
    expect(h.adapter.zoom).toHaveBeenLastCalledWith("in");

    for (const element of [textarea, select, editable, blank, plain]) element.remove();
  });
});

describe("the strategy on the chart (r6.s4.w4)", () => {
  /** The setup bars a stored trade carries in the drawn window's own row: the 4H bar whose
   *  close armed it, the 15m arm bar, the dip and the trigger, all before the entry. */
  const SETUP = {
    htfArmBarTime: String(ENTRY - 8 * 3_600_000),
    armBarTime: String(ENTRY - 4 * 3_600_000),
    dipBarTime: String(ENTRY - 2 * 3_600_000),
    triggerBarTime: String(ENTRY - TF_MS_15M),
    stopPrice: "89000",
  };

  it("draws the selected trade's setup from the drawn window's own row", async () => {
    // The run read's row carries no setup (w2 maps it to null); the drawn window's row does.
    const row = trade({ ...SETUP });
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ trades: [tradeRow()] })) as never,
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ series: "primary", trades: [row] }) })),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
    // Nothing is selected yet, so no setup table.
    expect(screen.queryByRole("table", { name: "Selected trade — setup and stop" })).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    await waitFor(() => expect(h.adapter.setSelectedTrade).toHaveBeenLastCalledWith(row, "primary"));
    const table = await screen.findByRole("table", { name: "Selected trade — setup and stop" });
    const rows = within(table)
      .getAllByRole("row")
      .map((tr) => [...tr.querySelectorAll("th, td")].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["what", "bar (open) / price"],
      ["arm (15m)", "2025-04-10 20:00 UTC"],
      ["arm (4h)", "2025-04-10 16:00 UTC"],
      ["dip", "2025-04-10 22:00 UTC"],
      ["trigger", "2025-04-10 23:45 UTC"],
      ["stop", "89,000.00"],
    ]);
    expect(within(table).getByText("89,000.00").getAttribute("data-exact")).toBe("89000");
    expect(screen.getByRole("region", { name: "Selected trade" })).toBeTruthy();
  });

  it("passes the higher-timeframe leg to the adapter", async () => {
    const row = trade({ ...SETUP });
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ usesHtf: false, trades: [tradeRow()] })) as never,
    );
    vi.mocked(commands.chartData).mockImplementation((async (args: { timeframe: string }) =>
      args.timeframe === "15m"
        ? ok(
            chartDto({
              timeframe: "15m",
              candles: [candle(ENTRY)],
              run: runLayer({ series: "primary", trades: [row] }),
            }),
          )
        : ok(chartDto({ run: runLayer({ series: "htf", trades: [row] }) }))) as never);
    await open("#/chart?run=run-1");
    // The 15m leg is over the bar cap, so the tab asks for a trade first.
    await screen.findByText(/more than one read/);

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));
    await waitFor(() => expect(h.adapter.setSelectedTrade).toHaveBeenLastCalledWith(row, "primary"));

    fireEvent.click(screen.getByRole("button", { name: /^4h/ }));
    await waitFor(() => expect(h.adapter.setSelectedTrade).toHaveBeenLastCalledWith(row, "htf"));
  });

  it("says the selected trade is not in the drawn window when the window's rows lack it", async () => {
    // The run read lists a trade the drawn window does not carry.
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ trades: [tradeRow()] })) as never,
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ trades: [] }) })),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    expect(await screen.findByText("The selected trade is not in the drawn 4h window.")).toBeTruthy();
    expect(h.adapter.setSelectedTrade).toHaveBeenLastCalledWith(null, "htf");
    expect(screen.queryByRole("table", { name: "Selected trade — setup and stop" })).toBeNull();
  });

  it("says a trade that records no setup records none", async () => {
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ trades: [tradeRow()] })) as never,
    );
    // The default answer's row carries all four bar times as null.
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    expect(await screen.findByText("This trade records no setup.")).toBeTruthy();
  });

  it("shows a dash for a setup bar the trade did not record", async () => {
    const row = trade({ ...SETUP, dipBarTime: null, htfArmBarTime: null, stopPrice: null });
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ trades: [tradeRow()] })) as never,
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ series: "primary", trades: [row] }) })),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));

    const table = await screen.findByRole("table", { name: "Selected trade — setup and stop" });
    const text = within(table)
      .getAllByRole("row")
      .map((tr) => [...tr.querySelectorAll("th, td")].map((cell) => cell.textContent));
    expect(text).toContainEqual(["dip", "—"]);
    expect(text).toContainEqual(["stop", "—"]);
  });

  it("clears the selected trade's setup when a free chart replaces the run", async () => {
    const row = trade({ ...SETUP });
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ trades: [tradeRow()] })) as never,
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ series: "primary", trades: [row] }) })),
    );
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: /^Trade 1, long/ }));
    await screen.findByRole("table", { name: "Selected trade — setup and stop" });

    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    window.location.hash = "#/chart";
    fireEvent(window, new HashChangeEvent("hashchange"));

    await waitFor(() => expect(h.adapter.setSelectedTrade).toHaveBeenLastCalledWith(null, "primary"));
    expect(screen.queryByRole("table", { name: "Selected trade — setup and stop" })).toBeNull();
  });

  it("lists WT1 and the band edge in the bars table", async () => {
    const overlays: ChartOverlayDto[] = [
      { kind: "line", label: "ema:5", values: ["90000", "90100"] },
      { kind: "line", label: "ema:11", values: ["89900", "90200"] },
      {
        kind: "bandEdge",
        label: "max(ema:5,ema:11)",
        members: ["ema:5", "ema:11"],
        values: ["90000", "90250"],
      },
      { kind: "oscillator", label: "wavetrend:9:12", values: [null, "-12.5"] },
    ];
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ overlays, notDrawn: [] }) })),
    );
    await open("#/chart?run=run-1");

    fireEvent.click(await screen.findByText(/Bars, levels and lines/));
    const table = await screen.findByRole("table", { name: "Bars, levels and lines" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent);
    expect(headers).toContain("max(ema:5,ema:11)");
    expect(headers).toContain("wavetrend:9:12");
    // A WT1 value is not a price: it shows the read's exact text, not `-12.50`.
    const wt1 = within(table).getByText("-12.5");
    expect(wt1.getAttribute("data-exact")).toBe("-12.5");
    // The band edge is a price like any line.
    expect(within(table).getByText("90,250.00")).toBeTruthy();
  });

  it("names the WaveTrend operand in the empty-rule note", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer({ overlays: [], notDrawn: [] }) })),
    );
    await open("#/chart?run=run-1");

    expect(
      await screen.findByText(
        "This rule uses no S/R, pivot, candle-pattern, EMA, SMA or WaveTrend operand on 4h.",
      ),
    ).toBeTruthy();
  });
});

describe("the chart canvas aligned to canvas v9 (r7.s2.w2)", () => {
  /** The text between the first `${selector} {` and the next `}` of the Chart tab's sheet. */
  function ruleBody(sheet: string, selector: string): string {
    const start = sheet.indexOf(`${selector} {`);
    expect(start, `chart-tab.css has no ${selector} rule`).toBeGreaterThanOrEqual(0);
    return sheet.slice(start, sheet.indexOf("}", start));
  }

  /** The first class of each child of `parent`. */
  function firstClasses(parent: Element): (string | undefined)[] {
    return Array.from(parent.children).map((child) => child.classList[0]);
  }

  const TAG_HOLDOUT = { holdoutStartMs: String(ENTRY), barsWithheld: 0 };

  it("fills the content track: the draw rail, the canvas pane and the right rail", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    const region = screen.getByRole("region", { name: "Chart" });
    expect(firstClasses(region)).toEqual(["cw-tool", "cw-body"]);
    const body = region.querySelector(".cw-body") as Element;
    expect(firstClasses(body)).toEqual(["draw-rail", "cw-main", "rrail"]);
    const main = body.querySelector(".cw-main") as Element;
    expect(firstClasses(main)).toEqual(["cv-wrap"]);
    expect(main.querySelector(".cv-wrap")?.firstElementChild?.classList.contains("cw-canvas")).toBe(true);

    const sheet = fs.readFileSync(`${nodeRuntime.cwd()}/ui/src/styles/chart-tab.css`, "utf8");
    expect(ruleBody(sheet, ".cw")).toContain("height: calc(100% + 2 * var(--sp-6))");
    expect(ruleBody(sheet, ".cw")).toContain("margin: calc(-1 * var(--sp-6))");
    expect(ruleBody(sheet, ".cv-wrap")).toContain("position: relative");
    expect(ruleBody(sheet, ".cv-wrap")).toContain("flex: 1");
    expect(ruleBody(sheet, ".cw-canvas")).toContain("position: absolute");
    expect(ruleBody(sheet, ".cw-canvas")).toContain("inset: 0");
    expect(ruleBody(sheet, ".tstrip")).toContain("height: 170px");
  });

  it("shows the drawing tools as not built yet in the draw rail", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    const rail = document.querySelector(".draw-rail") as Element;
    expect(rail.textContent).toBe("Drawing tools: not built yet");
    expect(rail.querySelector(".not-built")?.getAttribute("title")).toBe("Drawing tools — not built yet");
    expect(rail.querySelector("button")).toBeNull();
  });

  it("shows the last bar's OHLC in the legend, and the bar under the crosshair while it moves", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    const legend = await screen.findByRole("group", { name: "OHLC legend" });
    const line = legend.querySelector(".ro-l1") as Element;
    for (const part of [
      "BTCUSDT · 4h",
      "2026-02-05 00:00 UTC",
      "O 93,548.80",
      "H 94,449.20",
      "L 93,460.20",
      "C 93,810.00",
    ]) {
      expect(line.textContent).toContain(part);
    }
    expect(line.querySelectorAll("b.bull")).toHaveLength(4);
    expect(legend.querySelector('[data-exact="93548.8"]')).not.toBeNull();

    const moved = h.adapter.onCrosshairMove.mock.calls.at(-1)?.[0] as (open: string | null) => void;
    act(() => moved(String(FIRST)));
    expect(line.textContent).toContain("2025-01-01 00:00 UTC");
    act(() => moved(null));
    expect(line.textContent).toContain("2026-02-05 00:00 UTC");
  });

  it("shows the change and the candle anatomy as not built yet, never a number", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    const legend = await screen.findByRole("group", { name: "OHLC legend" });
    expect(legend.querySelector(".ro-l1 .not-built")?.getAttribute("title")).toBe(
      "Change from the previous close — not built yet",
    );
    const row = legend.querySelector(".ro-row") as Element;
    expect(row.textContent).toBe("AnatomyCandle anatomy: not built yet");
    expect(row.querySelector(".not-built")?.getAttribute("title")).toBe("Candle anatomy — not built yet");
    expect(legend.textContent).not.toContain("%");
  });

  it("tags the holdout band on the canvas of a free chart", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto({ holdout: TAG_HOLDOUT })));
    await open("#/chart");
    await screen.findByText("Holdout — from 2025-04-11 UTC · agents can't test here");
    const tag = document.querySelector(".cv-wrap .cv-ho-tag") as Element;
    expect(tag.getAttribute("role")).toBe("note");
    expect(tag.textContent).toBe("Holdout — from 2025-04-11 UTC · agents can't test here");
    expect(document.querySelector(".cw-notes")?.textContent).not.toContain("Holdout");
  });

  it("keeps the holdout sentence in the rail's notes when no loaded bar is inside", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ holdout: { holdoutStartMs: String(LAST + DAY), barsWithheld: 0 } })),
    );
    await open("#/chart");
    await screen.findByText("Holdout — from 2026-02-06 UTC · agents can't test here");
    expect(document.querySelector(".cv-ho-tag")).toBeNull();
    expect(document.querySelector(".cw-notes")?.textContent).toContain(
      "Holdout — from 2026-02-06 UTC · agents can't test here",
    );
  });

  it("keeps a run's withheld note in the rail's notes, with no tag", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ run: runLayer(), holdout: { holdoutStartMs: String(ENTRY), barsWithheld: 12 } })),
    );
    await open("#/chart?run=run-1");
    await screen.findByText("Holdout from 2025-04-11 UTC — 12 bars withheld");
    expect(document.querySelector(".cv-ho-tag")).toBeNull();
    expect(document.querySelector(".cw-notes")?.textContent).toContain(
      "Holdout from 2025-04-11 UTC — 12 bars withheld",
    );
  });

  it("opens on the latest bars, not the whole window (#456)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.showLatest).toHaveBeenCalledTimes(1));
    expect(h.adapter.centerOn).not.toHaveBeenCalled();
  });

  it("shows a refused date over the canvas without moving it, and clears the crosshair (#505)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
    goTo("not a date");
    const refusal = await screen.findByText("Type a UTC date as YYYY-MM-DD or YYYY-MM-DD HH:mm.");
    const alerts = refusal.closest(".cv-alerts");
    expect(alerts).not.toBeNull();
    expect(alerts?.closest(".cv-wrap")).not.toBeNull();
    expect(h.adapter.clearCrosshair).toHaveBeenCalledTimes(1);
    expect(document.querySelector("section.cw > .cw-msg")).toBeNull();
  });

  it("shows the loading sentence over the canvas, not above it", async () => {
    vi.mocked(commands.chartData).mockReturnValue(new Promise(() => {}) as never);
    await open("#/chart");
    const loading = await screen.findByText("Loading BTCUSDT 4h…");
    expect(loading.closest(".cv-over")).not.toBeNull();
  });

  it("shows a refused read over the canvas, not above it", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(failure("refused") as never);
    await open("#/chart");
    const alert = await screen.findByRole("alert");
    expect(alert.closest(".cv-over")).not.toBeNull();
  });

  it("carries every candle's exact open, high, low, close and volume, with no run (#420)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    fireEvent.click(await screen.findByText("Candles — 2 bars (open, high, low, close, volume)"));
    const table = await screen.findByRole("table", { name: "Candles — open, high, low, close, volume" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "bar",
      "open",
      "high",
      "low",
      "close",
      "volume",
    ]);
    const first = within(table).getAllByRole("row")[1];
    expect(Array.from(first.querySelectorAll("td")).map((cell) => cell.textContent)).toEqual([
      "2025-01-01 00:00 UTC",
      "93,548.80",
      "94,449.20",
      "93,460.20",
      "93,810.00",
      "13962.019",
    ]);
    expect(Array.from(first.querySelectorAll("[data-exact]")).map((el) => el.getAttribute("data-exact"))).toEqual([
      "93548.8",
      "94449.2",
      "93460.2",
      "93810",
      "13962.019",
    ]);
  });

  it("carries the candle table on a run's chart too (#420)", async () => {
    await open("#/chart?run=run-1");
    expect(await screen.findByText("Candles — 2 bars (open, high, low, close, volume)")).toBeTruthy();
  });

  it("renders exactly the canvas strings this item adds", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto({ holdout: TAG_HOLDOUT })));
    await open("#/chart");
    const legend = await screen.findByRole("group", { name: "OHLC legend" });
    const candles = screen.getByRole("region", { name: "Candles" });
    expect([
      (document.querySelector(".draw-rail") as Element).textContent,
      (legend.querySelector("b.mono") as Element).textContent,
      (legend.querySelector(".ro-k") as Element).textContent,
      ...Array.from(document.querySelectorAll(".draw-rail .not-built, .cv-wrap .not-built")).map((el) => el.getAttribute("title")),
      (document.querySelector(".cv-ho-tag") as Element).textContent,
      (candles.querySelector("summary") as Element).textContent,
    ]).toEqual([
      "Drawing tools: not built yet",
      "BTCUSDT · 4h",
      "Anatomy",
      "Drawing tools — not built yet",
      "Change from the previous close — not built yet",
      "Candle anatomy — not built yet",
      "Holdout — from 2025-04-11 UTC · agents can't test here",
      "Candles — 2 bars (open, high, low, close, volume)",
    ]);
  });
});

describe("the chart toolbar, rail and trade strip aligned to canvas v9 (r7.s2.w3)", () => {
  /** The text between the first `${selector} {` and the next `}` of the Chart tab's sheet. */
  function ruleBody(sheet: string, selector: string): string {
    const start = sheet.indexOf(`${selector} {`);
    expect(start, `chart-tab.css has no ${selector} rule`).toBeGreaterThanOrEqual(0);
    return sheet.slice(start, sheet.indexOf("}", start));
  }

  /** The first class of each child of `parent`. */
  function firstClasses(parent: Element): (string | undefined)[] {
    return Array.from(parent.children).map((child) => child.classList[0]);
  }

  /** The Layers section whose name is `name`. */
  function layerSection(name: string): Element {
    const head = Array.from(document.querySelectorAll(".lg-n")).find((el) => el.textContent === name);
    expect(head, `no Layers section ${name}`).toBeDefined();
    return (head as Element).closest(".lg") as Element;
  }
  /** Each row of a Layers section as [label, count]. */
  function layerRows(section: Element): (string | null)[][] {
    return Array.from(section.querySelectorAll(".lg-sub")).map((row) => [
      row.querySelector(".mono")?.textContent ?? null,
      row.querySelector(".lg-c")?.textContent ?? null,
    ]);
  }
  /** The title of every not-built chip under `root`, in DOM order. */
  function notBuiltTitles(root: ParentNode): (string | null)[] {
    return Array.from(root.querySelectorAll(".not-built")).map((el) => el.getAttribute("title"));
  }

  const sheetText = (): string => fs.readFileSync(`${nodeRuntime.cwd()}/ui/src/styles/chart-tab.css`, "utf8");

  const FREE_TITLES = [
    "All timeframes — not built yet",
    "Indicator picker — not built yet",
    "Chart layouts — not built yet",
    "Drawing tools — not built yet",
    "Change from the previous close — not built yet",
    "Candle anatomy — not built yet",
    "Show or hide indicators — not built yet",
    "Show or hide structure — not built yet",
    "Market structure — not built yet",
    "Show or hide candle patterns — not built yet",
    "Candle patterns — not built yet",
    "Show or hide trades — not built yet",
    "Binding a paper session — not built yet",
    "Drawings — not built yet",
    "Show or hide example marks — not built yet",
  ];

  /** A free chart: the read answers with candles and no run. */
  async function openFree() {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
  }

  /** A run's chart with one stored trade, once its strip table is there. */
  async function openRunWithTrade() {
    vi.mocked(commands.getBacktestRun).mockResolvedValue(ok(runDto({ trades: [tradeRow()] })));
    await open("#/chart?run=run-1");
    return screen.findByRole("table", { name: "Trades in the run" });
  }

  it("lays out a run's chart as canvas v9 does: the canvas, the trade strip below it, the rail beside", async () => {
    await open("#/chart?run=run-1");
    await screen.findByRole("table", { name: "Trades in the run" });
    const body = document.querySelector(".cw-body") as Element;
    expect(firstClasses(body)).toEqual(["draw-rail", "cw-main", "rrail"]);
    expect(firstClasses(body.querySelector(".cw-main") as Element)).toEqual(["cv-wrap", "tstrip"]);
    const chip = document.querySelector(".ctx-chip") as Element;
    expect(chip.classList.contains("ctx-bt")).toBe(true);
    expect(chip.textContent).toBe("Backtest run run-1 · 4h");

    const sheet = sheetText();
    expect(ruleBody(sheet, ".cw-body")).toContain("grid-template-columns: 40px minmax(0, 1fr) 304px");
    expect(ruleBody(sheet, ".cw-body.rail-closed")).toContain("grid-template-columns: 40px minmax(0, 1fr) 0");
    expect(ruleBody(sheet, ".tstrip")).toContain("height: 170px");
    expect(ruleBody(sheet, ".cw-tool")).toContain("height: 42px");
  });

  it("opens the held pairs from the pair chip and charts the one picked", async () => {
    await openFree();
    const chip = screen.getByRole("button", { name: "Pair: BTCUSDT" });
    expect(chip.textContent).toBe("BBTCUSDTPERPBinance");
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-expanded")).toBe("true");

    const list = screen.getByRole("dialog", { name: "Pairs" });
    expect((list.querySelector(".sym-sec") as Element).textContent).toBe("Bars on server4ready to chart");
    expect(within(list).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "BBTCUSDTon chartBinance",
      "EETHUSDTBinance",
      "SSOLUSDTBinance",
      "XXRPUSDTBinance",
    ]);
    expect(notBuiltTitles(list)).toEqual(["Symbol search — not built yet"]);

    fireEvent.click(within(list).getByRole("button", { name: /^ETHUSDT/ }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "ETHUSDT",
        timeframe: "4h",
        fromMs: null,
        toMs: null,
        runId: null,
      }),
    );
    expect(screen.queryByRole("dialog", { name: "Pairs" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pair: ETHUSDT" })).toBeTruthy();
  });

  it("closes the pair list on Escape", async () => {
    await openFree();
    const chip = screen.getByRole("button", { name: "Pair: BTCUSDT" });
    fireEvent.click(chip);
    expect(screen.getByRole("dialog", { name: "Pairs" })).toBeTruthy();
    fireEvent.keyDown(chip, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Pairs" })).toBeNull();
  });

  it("shows a run's pair as a chip that opens nothing", async () => {
    await open("#/chart?run=run-1");
    await screen.findByText("Backtest run run-1 · 4h");
    expect(screen.queryByRole("button", { name: /^Pair: / })).toBeNull();
    const chip = document.querySelector(".sym-btn") as Element;
    expect(chip.tagName).toBe("SPAN");
    expect(chip.getAttribute("title")).toBe("The run sets the pair");
    expect(chip.textContent).toBe("BBTCUSDTPERPBinance");
  });

  it("offers the free chart's timeframes in canvas v9's row, with every other interval not built yet", async () => {
    await openFree();
    const row = document.querySelector(".tf-row") as Element;
    expect(Array.from(row.querySelectorAll("button")).map((button) => button.textContent)).toEqual([
      "15m",
      "4h",
      "1d",
    ]);
    expect((row.querySelector(".is-active") as Element).textContent).toBe("4h");
    expect(notBuiltTitles(row)).toEqual(["All timeframes — not built yet"]);
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "1d" }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "1d",
        fromMs: null,
        toMs: null,
        runId: null,
      }),
    );
  });

  it("shows a run's two legs in the timeframe row", async () => {
    await open("#/chart?run=run-1");
    await screen.findByText("Backtest run run-1 · 4h");
    const row = document.querySelector(".tf-row") as Element;
    const buttons = Array.from(row.querySelectorAll("button"));
    expect(buttons.map((button) => button.textContent)).toEqual(["15m", "4h"]);
    expect(buttons.map((button) => button.getAttribute("title"))).toEqual([
      "Primary timeframe",
      "Higher timeframe",
    ]);
    expect((row.querySelector(".is-active") as Element).textContent).toBe("4h");
  });

  it("goes to a date from the Go to date popover, which Go and Escape close", async () => {
    await openFree();
    const opener = screen.getByRole("button", { name: "Go to date" });
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Go to (UTC)")).toBeNull();
    fireEvent.click(opener);
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    fireEvent.change(screen.getByLabelText("Go to (UTC)"), { target: { value: "2025-02-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(h.adapter.centerOn).toHaveBeenCalledWith(String(Date.UTC(2025, 1, 1)));
    expect(screen.queryByLabelText("Go to (UTC)")).toBeNull();

    fireEvent.click(opener);
    const field = screen.getByLabelText("Go to (UTC)") as HTMLInputElement;
    expect(field.value).toBe("2025-02-01");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByLabelText("Go to (UTC)")).toBeNull();
  });

  it("shows + Indicator and the layout picker as not built yet in v9's place, with no zoom buttons", async () => {
    await openFree();
    const later = Array.from(document.querySelectorAll(".cw-tool .cwt-later"));
    expect(later).toHaveLength(2);
    expect(later[0].textContent).toBe("+ IndicatorIndicator picker: not built yet");
    expect(notBuiltTitles(later[1])).toEqual(["Chart layouts — not built yet"]);
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom out" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Indicator/ })).toBeNull();
  });

  it("names a free chart Free chart in the context chip", async () => {
    await openFree();
    const chip = document.querySelector(".ctx-chip") as Element;
    expect(chip.classList.contains("ctx-free")).toBe(true);
    expect(chip.textContent).toBe("Free chart");
  });

  it("hides and shows the right rail, and Layers opens it on the Layers tab", async () => {
    await openFree();
    const toggle = screen.getByRole("button", { name: "Hide right rail" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Inspector" }));
    fireEvent.click(toggle);
    expect((document.querySelector(".cw-body") as Element).classList.contains("rail-closed")).toBe(true);
    expect(document.querySelector(".rrail")).toBeNull();
    expect(document.querySelectorAll(".rrail-closed")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Show right rail" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    expect(document.querySelector(".rrail")).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Layers" }).getAttribute("aria-selected")).toBe("true");
  });

  it("shows the rail's three tabs, Layers first in view, and the chart agent as not built yet", async () => {
    await openFree();
    const tabs = within(screen.getByRole("tablist", { name: "Right rail" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Inspector", "Layers", "✦Agent"]);
    expect(screen.getByRole("tab", { name: "Layers" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: /Agent/ }));
    const panel = screen.getByRole("tabpanel", { name: "Agent" });
    expect(panel.textContent).toBe("Chart agent: not built yet");
    expect(notBuiltTitles(panel)).toEqual(["Chart agent — not built yet"]);
  });

  it("shows a clicked bar's values in the Inspector, with Explain not built yet, when marking is off, and drops it on another pair", async () => {
    await openFree();
    act(() => fireCandleClick(String(FIRST)));
    expect(screen.getByRole("tab", { name: "Inspector" }).getAttribute("aria-selected")).toBe("true");
    const bar = screen.getByRole("region", { name: "Bar" });
    expect((bar.querySelector(".ins-h") as Element).textContent).toBe("Bar2025-01-01 00:00 UTC");
    expect(Array.from(bar.querySelectorAll("dt")).map((el) => el.textContent)).toEqual([
      "open",
      "high",
      "low",
      "close",
      "volume",
    ]);
    expect(Array.from(bar.querySelectorAll("dd")).map((el) => el.textContent)).toEqual([
      "93,548.80",
      "94,449.20",
      "93,460.20",
      "93,810.00",
      "13962.019",
    ]);
    expect(notBuiltTitles(bar)).toEqual(["Explain this bar — not built yet"]);
    expect(commands.writeMark).not.toHaveBeenCalled();

    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto({ pair: "ETHUSDT" })));
    await pickPair("ETHUSDT");
    await screen.findByText("ETHUSDT · 4h");
    expect(screen.queryByRole("region", { name: "Bar" })).toBeNull();
    expect(document.querySelector(".ins-empty")).not.toBeNull();
  });

  it("says a clicked bar inside the holdout is frozen, with no Explain", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(chartDto({ holdout: { holdoutStartMs: String(ENTRY), barsWithheld: 0 } })),
    );
    await open("#/chart");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
    act(() => fireCandleClick(String(LAST)));
    const bar = screen.getByRole("region", { name: "Bar" });
    expect((bar.querySelector(".ho-note") as Element).textContent).toBe(
      "This bar is inside the frozen holdout; agents can't test here.",
    );
    expect(notBuiltTitles(bar)).toEqual([]);
  });

  it("shows the Inspector's empty state with a drawing's fields not built yet", async () => {
    await openFree();
    fireEvent.click(screen.getByRole("tab", { name: "Inspector" }));
    const empty = document.querySelector(".ins-empty") as Element;
    expect(empty.textContent).toBe(
      "Click a bar to see what the server sees there.A drawing's stored fields: not built yet",
    );
    expect(notBuiltTitles(empty)).toEqual(["A drawing's stored fields — not built yet"]);
  });

  it("lists a run's layers, the volume and the operands it does not draw in the Layers rail (#507)", async () => {
    await open("#/chart?run=run-1");
    await screen.findByText("Not drawn on the 4h leg");
    const indicators = layerSection("Indicators");
    expect(layerRows(indicators)).toEqual([
      ["Volume", null],
      ["ema:20", null],
    ]);
    expect((indicators.querySelector(".lg-h .lg-c") as Element).textContent).toBe("2");

    const structure = layerSection("Structure");
    expect(layerRows(structure)).toEqual([
      ["support:3-3-0.005-2-100", null],
      ["pivot_low:2-2", "1"],
    ]);
    expect((structure.querySelector(".lg-note") as Element).textContent).toBe(
      "Pivots appear on the bar that confirmed them. The faint marker is the peak; the solid one is when the strategy could know it.",
    );

    const patterns = layerSection("Candle patterns");
    expect(layerRows(patterns)).toEqual([["cdl:engulfing", "1"]]);
    expect((patterns.querySelector(".pl") as Element).textContent).toBe("bullish · below barbearish · aboveneutral");

    const trades = layerSection("Trades");
    expect((trades.querySelector(".lg-h .lg-c") as Element).textContent).toBe("1");
    expect((trades.querySelector(".pl") as Element).textContent).toBe("winnerloseropen");

    const notDrawn = layerSection("Not drawn on the 4h leg");
    expect(layerRows(notDrawn)).toEqual([["rsi:14", null]]);
    expect((notDrawn.querySelector(".lg-h .lg-c") as Element).textContent).toBe("1");
    expect((notDrawn.querySelector(".lg-note") as Element).textContent).toBe(
      "The rule reads these on this leg. The chart draws only S/R levels, pivots, candle patterns, EMA, SMA, WaveTrend and band edges, so it lists the rest here.",
    );
    expect(notBuiltTitles(layerSection("My drawings"))).toEqual(["Drawings — not built yet"]);
  });

  it("shows a free chart's Layers: the volume only, and what needs a run or a later spine as not built yet", async () => {
    await openFree();
    expect(layerRows(layerSection("Indicators"))).toEqual([["Volume", null]]);
    expect(notBuiltTitles(layerSection("Structure"))).toEqual([
      "Show or hide structure — not built yet",
      "Market structure — not built yet",
    ]);
    expect(notBuiltTitles(layerSection("Candle patterns"))).toEqual([
      "Show or hide candle patterns — not built yet",
      "Candle patterns — not built yet",
    ]);
    const trades = layerSection("Trades");
    expect(trades.classList.contains("is-dis")).toBe(true);
    expect((trades.querySelector(".lg-h .lg-c") as Element).textContent).toBe("0");
    expect(trades.textContent).toContain("No run is open, so there are no trades to draw.");
    expect(notBuiltTitles(trades)).toEqual([
      "Show or hide trades — not built yet",
      "Binding a paper session — not built yet",
    ]);
    const names = Array.from(document.querySelectorAll(".lg-n")).map((el) => el.textContent ?? "");
    expect(names.some((name) => name.startsWith("Not drawn"))).toBe(false);
  });

  it("says a run's empty structure and patterns hold none in the drawn window, not that they are not built (CR3)", async () => {
    // Before the chart read answers, a section names nothing: neither the chip nor "None" is true yet (C-1).
    const read = deferred<unknown>();
    vi.mocked(commands.chartData).mockReturnValue(read.promise as never);
    await open("#/chart?run=run-1");
    await screen.findByText("Backtest run run-1 · 4h");
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));
    for (const name of ["Structure", "Candle patterns"]) {
      const section = layerSection(name);
      expect(section.querySelector(".lg-note")).toBeNull();
      expect(section.textContent).not.toContain("None in the drawn window");
    }
    expect(notBuiltTitles(document)).not.toContain("Market structure — not built yet");
    expect(notBuiltTitles(document)).not.toContain("Candle patterns — not built yet");

    await act(async () => read.resolve(ok(chartDto({ run: runLayer({ overlays: [], notDrawn: [] }) }))));
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
    const structure = layerSection("Structure");
    expect((structure.querySelector(".lg-note") as Element).textContent).toBe("None in the drawn window");
    expect(notBuiltTitles(structure)).toEqual(["Show or hide structure — not built yet"]);
    const patterns = layerSection("Candle patterns");
    expect((patterns.querySelector(".lg-note") as Element).textContent).toBe("None in the drawn window");
    expect(notBuiltTitles(patterns)).toEqual(["Show or hide candle patterns — not built yet"]);
  });

  it("draws canvas v9's trade strip: the side tag, the stop, the bars held and the R by outcome (#507)", async () => {
    const table = await openRunWithTrade();
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "#",
      "side",
      "entry",
      "price",
      "exit",
      "price",
      "stop",
      "bars",
      "reason",
      "R",
    ]);
    const row = within(table).getAllByRole("row")[1];
    expect(Array.from(row.querySelectorAll("th, td")).map((cell) => cell.textContent)).toEqual([
      "1",
      "long",
      "2025-04-11 00:00 UTC",
      "90,000.00",
      "2025-04-12 00:00 UTC",
      "92,000.00",
      "89,000.00",
      "96",
      "take_profit",
      "+2.00 R",
    ]);
    expect(row.querySelector(".dir-tag.dir-long")).not.toBeNull();
    expect((row.lastElementChild as Element).classList.contains("bull")).toBe(true);
    expect((document.querySelector(".ts-h") as Element).textContent).toBe(
      "Tradesrun-1 · 1 of 1 in the drawn windowclick a row to center it",
    );
  });

  it("shows v9's setup column on a setup strategy's run: the drawn window's bars, else not built yet", async () => {
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(
        runDto({
          trades: [
            tradeRow(),
            tradeRow({ entryFillTime: String(EARLIER_ENTRY), exitFillTime: String(EARLIER_ENTRY + DAY) }),
          ],
        }),
      ),
    );
    vi.mocked(commands.chartData).mockResolvedValue(
      ok(
        chartDto({
          run: runLayer({
            trades: [
              trade({
                armBarTime: String(ENTRY - 4 * 3_600_000),
                dipBarTime: String(ENTRY - 2 * 3_600_000),
                triggerBarTime: String(ENTRY - TF_MS_15M),
              }),
            ],
          }),
        }),
      ),
    );
    await open("#/chart?run=run-1");
    const table = await screen.findByRole("table", { name: "Trades in the run" });
    await waitFor(() =>
      expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
        "#",
        "side",
        "entry",
        "price",
        "exit",
        "price",
        "stop",
        "bars",
        "reason",
        "setup · arm → dip → trigger",
        "R",
      ]),
    );
    const rows = within(table).getAllByRole("row");
    expect(rows[1].querySelectorAll("th, td")[9].textContent).toBe("04-10 20:00 → 22:00 → 23:45");
    const outside = rows[2].querySelectorAll("th, td")[9];
    expect(notBuiltTitles(outside)).toEqual(["Setup outside the drawn window — not built yet"]);
    expect(outside.textContent).toBe("Setup outside the drawn window: not built yet");
  });

  it("picks a trade from anywhere on its row, marks the row, and shows it in the Inspector (#422, #506)", async () => {
    const table = await openRunWithTrade();
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));
    fireEvent.click(within(table).getByText("2025-04-11 00:00 UTC"));
    expect(h.adapter.centerOn).toHaveBeenCalledWith(String(ENTRY));
    expect(within(table).getAllByRole("row")[1].classList.contains("is-on")).toBe(true);
    expect(screen.getByRole("tab", { name: "Inspector" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("table", { name: "Selected trade — setup and stop" })).toBeTruthy();
    expect(commands.chartData).toHaveBeenCalledTimes(1);
  });

  it("lists every one of a run's trades in the strip (#507)", async () => {
    const rows = Array.from({ length: 25 }, (_, k) =>
      tradeRow({
        entryFillTime: String(ENTRY + k * DAY),
        exitFillTime: String(ENTRY + k * DAY + DAY),
      }),
    );
    vi.mocked(commands.getBacktestRun).mockResolvedValue(ok(runDto({ trades: rows })));
    await open("#/chart?run=run-1");
    const table = await screen.findByRole("table", { name: "Trades in the run" });
    expect(within(table).getAllByRole("row")).toHaveLength(26);
    expect(within(table).getByRole("button", { name: /^Trade 25, long/ })).toBeTruthy();
  });

  /** A run whose 15m leg is over the cap, on that leg, with the over-cap card showing. */
  async function openOverCapCard() {
    await openRunWithTrade();
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    return (await screen.findByText(/more than one read/)).closest(".cv-card") as HTMLElement;
  }

  it("shows canvas v9's over-cap card, whose Show trade 1 loads that trade's window", async () => {
    const card = await openOverCapCard();
    expect(card.classList.contains("nd")).toBe(true);
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Show trade 1",
      "Open the 4h leg",
    ]);
    fireEvent.click(within(card).getByRole("button", { name: "Show trade 1" }));
    await waitFor(() =>
      expect(commands.chartData).toHaveBeenLastCalledWith({
        pair: "BTCUSDT",
        timeframe: "15m",
        fromMs: String(ENTRY - HALF),
        toMs: String(ENTRY + HALF),
        runId: "run-1",
      }),
    );
  });

  it("opens the run's other leg from the over-cap card", async () => {
    const card = await openOverCapCard();
    fireEvent.click(within(card).getByRole("button", { name: "Open the 4h leg" }));
    await waitFor(() => expect(commands.chartData).toHaveBeenCalledTimes(2));
    expect(commands.chartData).toHaveBeenLastCalledWith({
      pair: "BTCUSDT",
      timeframe: "4h",
      fromMs: null,
      toMs: null,
      runId: "run-1",
    });
    await waitFor(() => expect(screen.queryByText(/more than one read/)).toBeNull());
  });

  it("shows the over-cap card alone when the run opens on a leg over the cap (CR6)", async () => {
    vi.mocked(commands.getBacktestRun).mockResolvedValue(
      ok(runDto({ primaryTimeframe: "15m", htfTimeframe: null, usesHtf: false, trades: [tradeRow()] })),
    );
    await open("#/chart?run=run-1");
    await screen.findByText(/Pick a trade to load 15m around it/);
    expect(screen.queryByText("Loading backtest run run-1…")).toBeNull();
    const over = document.querySelector(".cv-over") as Element;
    expect(over.children).toHaveLength(1);
    expect(Array.from(over.querySelectorAll("button")).map((button) => button.textContent)).toEqual([
      "Show trade 1",
    ]);
  });

  it("names the typed date, not an entry, when a leg switch reads around it (#502 C9)", async () => {
    vi.mocked(commands.chartData)
      .mockResolvedValueOnce(ok(chartDto({ run: runLayer() })))
      .mockReturnValue(new Promise(() => {}) as never);
    await open("#/chart?run=run-1");
    await waitFor(() => expect(h.adapter.setCandles).toHaveBeenCalledTimes(1));
    goTo("2025-04-11");
    expect(h.adapter.centerOn).toHaveBeenCalledWith(String(ENTRY));
    fireEvent.click(screen.getByRole("button", { name: /^15m/ }));
    expect(await screen.findByText("Loading 15m around 2025-04-11 00:00 UTC…")).toBeTruthy();
    expect(screen.queryByText(/around the entry at/)).toBeNull();
  });

  it("arms from the toolbar's Mark example, shows canvas v9's mark bar, and Done disarms it (#439)", async () => {
    await openFree();
    const toggle = screen.getByRole("button", { name: "Mark example" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".markbar")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const bar = document.querySelector(".markbar") as Element;
    expect((bar.querySelector("b") as Element).textContent).toBe("Mark example");
    expect(Array.from(bar.querySelectorAll(".mb-f > span")).map((el) => el.textContent)).toEqual(["Setup", "Note"]);
    expect(screen.getByLabelText("Note (optional)").getAttribute("placeholder")).toBe("what made this a setup");
    expect((bar.querySelector(".mb-ref") as Element).textContent).toBe("Reference — not an order");
    expect((bar.querySelector("[role=status]") as Element).textContent).toBe("click a candle to place it");

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(document.querySelector(".markbar")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    act(() => fireCandleClick(String(FIRST)));
    expect(commands.writeMark).not.toHaveBeenCalled();
  });

  it("keeps the marks table on screen while a write re-reads it (#439)", async () => {
    vi.mocked(commands.listMarks)
      .mockResolvedValueOnce(ok(markList({ marks: [mark()] })))
      .mockReturnValue(new Promise(() => {}) as never);
    vi.mocked(commands.writeMark).mockResolvedValue(ok(mark({ markId: "mark-2", barTime: String(LAST) })));
    await openFree();
    await screen.findByText("support-rejection longs");
    await arm();
    await act(async () => fireCandleClick(String(LAST)));
    await waitFor(() => expect(commands.listMarks).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Loading example marks…")).toBeNull();
    expect(screen.getByText("support-rejection longs")).toBeTruthy();
    expect(h.adapter.setMarks).toHaveBeenLastCalledWith([mark()]);
  });

  it("sends one withdraw however often its button is pressed (#439)", async () => {
    vi.mocked(commands.listMarks).mockResolvedValue(ok(markList({ marks: [mark()] })));
    vi.mocked(commands.withdrawMark).mockReturnValue(new Promise(() => {}) as never);
    await openFree();
    const button = await screen.findByRole("button", { name: "Withdraw mark 1" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(commands.withdrawMark).toHaveBeenCalledTimes(1);
  });

  it("tags each trade's and each mark's side, with no inert data-side left (#439)", async () => {
    vi.mocked(commands.listMarks).mockResolvedValue(ok(markList({ marks: [mark({ side: "short" })] })));
    const strip = await openRunWithTrade();
    expect(within(strip).getAllByRole("row")[1].querySelector(".dir-tag.dir-long")?.textContent).toBe("long");
    const marks = await screen.findByRole("table", { name: /Example marks/ });
    const tag = within(marks).getAllByRole("row")[1].querySelector(".dir-tag.dir-short");
    expect(tag?.textContent).toBe("short");
    expect(document.querySelector("[data-side]")).toBeNull();
    expect(sheetText()).not.toContain("data-side");
  });

  it("gives cw-setup a rule and keeps none for a control that is gone (#433, #502 C6)", () => {
    const sheet = sheetText();
    expect(ruleBody(sheet, '.cw-setup th[scope="row"]')).toContain("text-transform: none");
    for (const gone of [".cw-markarm", ".cw-markbar", ".cw-below", ".cw-ctx", ".cw-tool-lab"]) {
      expect(sheet, gone).not.toContain(gone);
    }
  });

  it("shows every control a later spine builds as not built yet, in canvas v9's order, on a free chart", async () => {
    await openFree();
    await screen.findByRole("group", { name: "OHLC legend" });
    expect(notBuiltTitles(document.querySelector("section.cw") as Element)).toEqual(FREE_TITLES);
  });
});

describe("the bound run chip and the toolbar width (#577)", () => {
  /** A run id as the server mints it: 36 characters, so the old chip ran past a 1440 px window. */
  const FULL_ID = "fb664bf4-98d2-4cce-98cd-250a39610f38";

  const sheetText = (): string => fs.readFileSync(`${nodeRuntime.cwd()}/ui/src/styles/chart-tab.css`, "utf8");

  /** The text between the first `${selector} {` and the next `}` of the Chart tab's sheet. */
  function ruleBody(sheet: string, selector: string): string {
    const start = sheet.indexOf(`${selector} {`);
    expect(start, `chart-tab.css has no ${selector} rule`).toBeGreaterThanOrEqual(0);
    return sheet.slice(start, sheet.indexOf("}", start));
  }

  async function openBound() {
    vi.mocked(commands.getBacktestRun).mockResolvedValue(ok(runDto({ runId: FULL_ID })));
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto({ run: runLayer({ runId: FULL_ID }) })));
    await open(`#/chart?run=${FULL_ID}`);
    return screen.findByRole("group", { name: `Backtest run ${FULL_ID} · 4h` });
  }

  it("shows the first 8 characters of the bound run's id and keeps the full id in its name and title (#577)", async () => {
    const chip = await openBound();
    expect(chip.classList.contains("ctx-chip")).toBe(true);
    expect(chip.classList.contains("ctx-bt")).toBe(true);
    expect(chip.textContent).toBe("Backtest run fb664bf4 · 4h");
    expect(chip.textContent).not.toContain(FULL_ID);
    expect(chip.getAttribute("title")).toBe(`Backtest run ${FULL_ID} · 4h`);
    expect(chip.getAttribute("aria-label")).toBe(`Backtest run ${FULL_ID} · 4h`);
  });

  it("keeps the free chart's chip reading Free chart, with its text in the truncating label (#577)", async () => {
    vi.mocked(commands.chartData).mockResolvedValue(ok(chartDto()));
    await open("#/chart");
    const chip = document.querySelector(".ctx-chip") as Element;
    expect(chip.classList.contains("ctx-free")).toBe(true);
    expect(chip.textContent).toBe("Free chart");
    expect((chip.querySelector(".ctx-label") as Element).textContent).toBe("Free chart");
    expect(chip.getAttribute("title")).toBeNull();
    expect(screen.queryByRole("group", { name: /Backtest run/ })).toBeNull();
  });

  it("makes the chip truncate and the rail toggle keep its size, so the toolbar cannot overflow (#577)", () => {
    const sheet = sheetText();
    const chip = ruleBody(sheet, ".ctx-chip");
    expect(chip).toContain("min-width: 0");
    expect(chip).toMatch(/max-width: \d+px/);
    expect(chip).toContain("overflow: hidden");
    const label = ruleBody(sheet, ".ctx-label");
    expect(label).toContain("min-width: 0");
    expect(label).toContain("overflow: hidden");
    expect(label).toContain("text-overflow: ellipsis");
    expect(label).toContain("white-space: nowrap");
    expect(ruleBody(sheet, ".cwt-rail")).toContain("flex-shrink: 0");
  });
});
