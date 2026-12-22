import type { AutopilotDecision } from "@dafung/core/protocol/wire";

export const MAX_MCP_SEAT_WAIT_MS = 25_000;
const POLL_INTERVAL_MS = 50;
const WAIT_ENDED = Symbol("seat wait ended");

interface SeatDecision {
  status: "waiting" | "decision" | "gameOver";
  autopilot?: AutopilotDecision;
}

interface SeatWaitNotices<Notice> {
  notices?: readonly Notice[];
  eventGap?: true;
}

export interface McpSeatWaitPage<
  Decision extends SeatDecision,
  Notice,
> extends SeatWaitNotices<Notice> {
  decision: Decision;
  eventCursor: string;
  hasMoreEvents: boolean;
}

export type McpSeatWaitResult<Decision extends SeatDecision, Notice> = SeatWaitNotices<Notice> &
  (
    | { status: "waiting" }
    | {
        status: "notice";
        permissions?: { decisionPoint: null; autopilot: AutopilotDecision | null };
      }
    | { status: "decision" | "gameOver"; decision: Decision }
  );

type ReadSeat<Decision extends SeatDecision, Notice> = (
  eventCursor: string | undefined,
  signal: AbortSignal,
) => McpSeatWaitPage<Decision, Notice> | Promise<McpSeatWaitPage<Decision, Notice>>;

interface McpSeatWaitOptions {
  timeoutMs: number;
  signal: AbortSignal;
}

export class McpSeatWait<Decision extends SeatDecision, Notice> {
  private eventCursor: string | undefined;
  private deliveredDecision: string | undefined;
  private lastAutopilot: AutopilotDecision | null | undefined;
  private inProgress = false;

  async next(
    read: ReadSeat<Decision, Notice>,
    { timeoutMs, signal }: McpSeatWaitOptions,
  ): Promise<McpSeatWaitResult<Decision, Notice>> {
    signal.throwIfAborted();
    if (this.inProgress) throw new Error("本席已有等待请求");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_MCP_SEAT_WAIT_MS)
      throw new RangeError(`等待时限须为 0 至 ${MAX_MCP_SEAT_WAIT_MS} 毫秒的整数`);
    this.inProgress = true;

    const deadline = performance.now() + timeoutMs;
    const stopped = Promise.withResolvers<typeof WAIT_ENDED>();
    const readAbort = new AbortController();
    const stop = (reason: unknown) => {
      stopped.resolve(WAIT_ENDED);
      readAbort.abort(reason);
    };
    const onAbort = () => stop(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const timer =
      timeoutMs > 0
        ? setTimeout(() => stop(new DOMException("等待时限已到", "TimeoutError")), timeoutMs)
        : undefined;

    let eventCursor = this.eventCursor;
    let deliveredDecision = this.deliveredDecision;
    let fingerprint = deliveredDecision;
    let previousAutopilot = this.lastAutopilot;
    let autopilot = previousAutopilot;
    const notices: Notice[] = [];
    const updates: SeatWaitNotices<Notice> = {};
    let result: McpSeatWaitResult<Decision, Notice> = { status: "waiting" };
    try {
      while (!readAbort.signal.aborted) {
        const page = await Promise.race([stopped.promise, read(eventCursor, readAbort.signal)]);
        signal.throwIfAborted();
        if (page === WAIT_ENDED) break;
        if (page.hasMoreEvents && page.eventCursor === eventCursor)
          throw new Error("事件分页游标未前进");
        eventCursor = page.eventCursor;
        if (page.notices !== undefined) notices.push(...page.notices);
        if (page.eventGap === true) updates.eventGap = true;
        const { decision } = page;
        autopilot = decision.autopilot ?? null;
        // 第一次读取只建立权限基准，之后的实际变化才单独通报。
        if (previousAutopilot === undefined) previousAutopilot = autopilot;
        if (decision.status === "waiting" || page.eventGap === true) deliveredDecision = undefined;

        fingerprint = decision.status === "decision" ? JSON.stringify(decision) : undefined;
        const changed = fingerprint !== undefined && fingerprint !== deliveredDecision;
        if (decision.status === "gameOver" || (decision.status === "decision" && changed)) {
          result = { status: decision.status, decision };
        } else if (
          decision.status === "waiting" &&
          (this.deliveredDecision !== undefined ||
            autopilot?.decisionPoint !== previousAutopilot?.decisionPoint ||
            autopilot?.on !== previousAutopilot?.on)
        ) {
          result = { status: "notice", permissions: { decisionPoint: null, autopilot } };
        } else if (notices.length > 0 || updates.eventGap === true) {
          result = { status: "notice" };
        } else {
          result = { status: "waiting" };
        }

        const remainingMs = deadline - performance.now();
        if (timeoutMs > 0 && remainingMs <= 0) break;
        if (page.hasMoreEvents) continue;
        if (result.status !== "waiting" || timeoutMs === 0) break;

        // 每页读取自行进出房间队列，真实计时器在队列外等待下一次读取。
        const nextPoll = Promise.withResolvers<void>();
        const pollTimer = setTimeout(
          () => nextPoll.resolve(),
          Math.min(POLL_INTERVAL_MS, remainingMs),
        );
        const wake = await Promise.race([stopped.promise, nextPoll.promise]);
        clearTimeout(pollTimer);
        if (wake === WAIT_ENDED) break;
      }

      signal.throwIfAborted();
      if (notices.length > 0) updates.notices = notices;
      this.eventCursor = eventCursor;
      this.deliveredDecision = fingerprint;
      this.lastAutopilot = autopilot;
      return { ...result, ...updates };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      this.inProgress = false;
    }
  }
}
