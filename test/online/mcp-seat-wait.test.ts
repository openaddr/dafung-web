import { expect, test } from "bun:test";
import { withGlobal } from "@sinonjs/fake-timers";
import { McpSeatWait, type McpSeatWaitPage } from "../../scripts/mcp-seat-wait";

const immediate = { timeoutMs: 0, signal: new AbortController().signal };

test("delivers candidate changes at the same decision point without repeating the previous decision", async () => {
  const first = { status: "decision", point: "capital", options: [8, 13] } as const;
  type Decision = Omit<typeof first, "options"> & { options: readonly number[] };
  const waiter = new McpSeatWait<Decision, never>();
  let decision: Decision = first;
  const read = () => ({ decision, eventCursor: "0", hasMoreEvents: false });

  expect(await waiter.next(read, immediate)).toEqual({ status: "decision", decision: first });
  expect(await waiter.next(read, immediate)).toEqual({ status: "waiting" });

  decision = { ...first, options: [13] };
  expect(await waiter.next(read, immediate)).toEqual({
    status: "decision",
    decision: { status: "decision", point: "capital", options: [13] },
  });
});

test("delivers private notices across pages alongside a gap, then continues from the new cursor", async () => {
  const decision = { status: "waiting" } as const;
  const waiter = new McpSeatWait<typeof decision, string>();
  const pages = new Map<string | undefined, McpSeatWaitPage<typeof decision, string>>([
    [undefined, { decision, eventCursor: "1", hasMoreEvents: true, notices: ["窥牌甲"] }],
    ["1", { decision, eventCursor: "2", hasMoreEvents: true, notices: ["窥牌乙"] }],
    ["2", { decision, eventCursor: "3", hasMoreEvents: false, eventGap: true }],
    ["3", { decision, eventCursor: "3", hasMoreEvents: false }],
  ]);
  const read = (cursor?: string) => {
    const page = pages.get(cursor);
    if (page === undefined) throw new Error(`unexpected test cursor ${cursor}`);
    return page;
  };

  expect(await waiter.next(read, immediate)).toEqual({
    status: "notice",
    notices: ["窥牌甲", "窥牌乙"],
    eventGap: true,
  });
  expect(await waiter.next(read, immediate)).toEqual({ status: "waiting" });
});

test("reports revoked authority once and redelivers the decision when authority returns", async () => {
  const first = { status: "decision", point: "reaction" } as const;
  type Decision = typeof first | { status: "waiting" };
  const waiter = new McpSeatWait<Decision, never>();
  let decision: Decision = first;
  const read = (): McpSeatWaitPage<Decision, never> => ({
    decision,
    eventCursor: "0",
    hasMoreEvents: false,
  });

  expect(await waiter.next(read, immediate)).toMatchObject({ status: "decision" });
  decision = { status: "waiting" };
  expect(await waiter.next(read, immediate)).toEqual({
    status: "notice",
    permissions: { decisionPoint: null, autopilot: null },
  });
  expect(await waiter.next(read, immediate)).toEqual({ status: "waiting" });
  decision = first;

  expect(await waiter.next(read, immediate)).toEqual({ status: "decision", decision: first });
});

test("reports only changes to the seat's autopilot permission while waiting", async () => {
  type Idle = {
    status: "waiting";
    turnNumber: number;
    autopilot?: { on: boolean; decisionPoint: string };
  };
  const waiter = new McpSeatWait<Idle, never>();
  let decision: Idle = {
    status: "waiting",
    turnNumber: 4,
    autopilot: { on: false, decisionPoint: "autopilot/0" },
  };
  const read = () => ({ decision, eventCursor: "0", hasMoreEvents: false });

  expect(await waiter.next(read, immediate)).toEqual({ status: "waiting" });
  decision = { ...decision, turnNumber: 5 };
  expect(await waiter.next(read, immediate)).toEqual({ status: "waiting" });

  const autopilot = { on: true, decisionPoint: "autopilot/1" };
  decision = { ...decision, autopilot };
  expect(await waiter.next(read, immediate)).toEqual({
    status: "notice",
    permissions: { decisionPoint: null, autopilot },
  });
  expect(await waiter.next(read, immediate)).toEqual({ status: "waiting" });

  decision = { status: "waiting", turnNumber: 5 };
  expect(await waiter.next(read, immediate)).toEqual({
    status: "notice",
    permissions: { decisionPoint: null, autopilot: null },
  });
  expect(await waiter.next(read, immediate)).toEqual({ status: "waiting" });
});

test("cancels an outstanding read promptly and lets the next wait recover its undelivered notices", async () => {
  const decision = { status: "waiting" } as const;
  const waiter = new McpSeatWait<typeof decision, string>();
  const controller = new AbortController();
  const reason = new Error("请求已取消");
  const reading = Promise.withResolvers<void>();
  const outstanding = Promise.withResolvers<McpSeatWaitPage<typeof decision, string>>();
  const lastPage = { decision, eventCursor: "2", hasMoreEvents: false };
  const read = (
    cursor?: string,
  ):
    | McpSeatWaitPage<typeof decision, string>
    | Promise<McpSeatWaitPage<typeof decision, string>> => {
    if (cursor === undefined)
      return { decision, eventCursor: "1", hasMoreEvents: true, notices: ["窥牌"] };
    if (cursor !== "1") throw new Error(`unexpected test cursor ${cursor}`);
    reading.resolve();
    return outstanding.promise;
  };

  const pending = waiter.next(read, { timeoutMs: 1_000, signal: controller.signal });
  await reading.promise;
  try {
    await expect(waiter.next(() => lastPage, immediate)).rejects.toThrow("本席已有等待请求");
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  } finally {
    controller.abort(reason);
    outstanding.resolve(lastPage);
    await Promise.allSettled([pending]);
  }

  expect(await waiter.next(read, immediate)).toEqual({ status: "notice", notices: ["窥牌"] });
});

test("delivers the terminal result together with the last page's private notice", async () => {
  const decision = { status: "gameOver", winner: 1 } as const;
  const waiter = new McpSeatWait<typeof decision, string>();

  expect(
    await waiter.next(
      () => ({ decision, eventCursor: "1", hasMoreEvents: false, notices: ["窥牌"] }),
      immediate,
    ),
  ).toEqual({ status: "gameOver", decision, notices: ["窥牌"] });
});

test("the wall-clock deadline releases a queued read and still delivers completed pages", async () => {
  const decision = { status: "waiting" } as const;
  const waiter = new McpSeatWait<typeof decision, string>();
  const outstanding = Promise.withResolvers<McpSeatWaitPage<typeof decision, string>>();
  let queuedSignal: AbortSignal | undefined;
  const read = (cursor: string | undefined, signal: AbortSignal) => {
    if (cursor === undefined)
      return { decision, eventCursor: "1", hasMoreEvents: true, notices: ["窥牌甲"] };
    if (cursor !== "1") throw new Error(`unexpected test cursor ${cursor}`);
    queuedSignal = signal;
    return outstanding.promise;
  };

  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  try {
    const waiting = waiter.next(read, { ...immediate, timeoutMs: 20 });
    await clock.tickAsync(0);
    expect(queuedSignal?.aborted).toBe(false);
    clock.tick(20);
    expect(await waiting).toEqual({
      status: "notice",
      notices: ["窥牌甲"],
    });
    expect(queuedSignal?.aborted).toBe(true);
  } finally {
    clock.uninstall();
    outstanding.resolve({ decision, eventCursor: "2", hasMoreEvents: false, notices: ["窥牌乙"] });
  }
  expect(await waiter.next(read, immediate)).toEqual({ status: "notice", notices: ["窥牌乙"] });
}, 2_000);
