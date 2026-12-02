// The shell's polled Library count (r7.s2.w4): the ordering guard of #568.
//
// `../bindings` is mocked, as in `useServerStatus.test.ts`. The 15 s poll is driven with fake timers, and
// each read's promise is settled by hand so that the answers arrive in a chosen order.

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const shellInfoMock = vi.fn();

vi.mock("../bindings", () => ({
  commands: {
    shellInfo: () => shellInfoMock(),
  },
}));

import { useStrategyCount } from "./useShellReads";

/** The poll cadence `useStrategyCount` runs at (15 s). */
const POLL_MS = 15_000;

/** One read's promise, and the function that answers it with a count. */
function deferredCount() {
  let settle!: (value: unknown) => void;
  const promise = new Promise((done) => {
    settle = done;
  });
  return {
    promise,
    answer: (strategyCount: number) => settle({ status: "ok", data: { strategyCount } }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useStrategyCount", () => {
  it("drops a late answer once a newer read's answer has applied (#568)", async () => {
    vi.useFakeTimers();
    const reads = [deferredCount(), deferredCount(), deferredCount(), deferredCount()];
    for (const read of reads) shellInfoMock.mockImplementationOnce(() => read.promise);
    const [first, second, third, fourth] = reads;

    const { result } = renderHook(() => useStrategyCount(0));
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(shellInfoMock).toHaveBeenCalledTimes(2);

    // An older answer still applies while nothing newer has applied.
    await act(async () => first.answer(3));
    expect(result.current).toBe(3);
    await act(async () => second.answer(4));
    expect(result.current).toBe(4);

    await act(() => vi.advanceTimersByTimeAsync(2 * POLL_MS));
    expect(shellInfoMock).toHaveBeenCalledTimes(4);
    await act(async () => fourth.answer(7));
    expect(result.current).toBe(7);
    // The third read answers after the fourth: its older count must not come back.
    await act(async () => third.answer(6));
    expect(result.current).toBe(7);
  });
});
