import type { GameEvent } from "@dafung/core/engine/game-events";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent, SeatIntentResult } from "@dafung/core/protocol/seat-interaction";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import type { PlayerSubmission, SubmissionResultMsg } from "@dafung/core/protocol/wire";
import type { CallToolRequestOptions, CallToolResult, Client } from "@modelcontextprotocol/client";
import type { McpSeatDecisionReply } from "./mcp-player-tools";
import type { McpTestRoom } from "./mcp-test-room";

export class McpToolError extends Error {
  constructor(
    readonly tool: string,
    message: string,
    readonly status?: number,
    readonly reasonCode?: string,
    readonly resync?: string,
  ) {
    super(`${tool}: ${message}`);
    this.name = "McpToolError";
  }
}

export function readMcpToolResult<T>(tool: string, result: CallToolResult): T {
  const block = result.content?.[0];
  if (block === undefined) throw new Error(`${tool}: 缺少 MCP 文本负载`);
  if (
    result.content.length !== 1 ||
    block.type !== "text" ||
    result.structuredContent !== undefined
  )
    throw new Error(`${tool}: MCP 工具结果必须只有一份 JSON 文本负载`);
  let payload: unknown;
  try {
    payload = JSON.parse(block.text);
  } catch (cause) {
    const message = result.isError
      ? `MCP 文本负载的 JSON 无效（${block.text}）`
      : "MCP 文本负载的 JSON 无效";
    throw new Error(`${tool}: ${message}`, { cause });
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    throw new Error(`${tool}: MCP 文本负载必须是 JSON 对象`);
  if (result.isError) {
    const { error, status, reasonCode, resync } = payload as Record<string, unknown>;
    if (
      typeof error !== "string" ||
      (status !== undefined && typeof status !== "number") ||
      (reasonCode !== undefined && typeof reasonCode !== "string") ||
      (resync !== undefined && typeof resync !== "string")
    )
      throw new Error(`${tool}: MCP 错误负载无效`);
    throw new McpToolError(tool, error, status, reasonCode, resync);
  }
  return payload as T;
}

type ObservationPage = ReturnType<McpTestRoom["observe"]>;
type EventGap = {
  reasonCode: "eventCursorExpired";
  afterCursor: string;
  resumedAtCursor: string;
};

export type SeatObservation = ObservationPage & { eventGap: EventGap | null };

type SubmittedIntent = {
  status: "submitted";
  submission: PlayerSubmission;
  receipt: SubmissionResultMsg;
};

export type McpSeatIntentResult =
  | SubmittedIntent
  | { status: "draft" }
  | Extract<SeatIntentResult, { status: "unavailable" }>;

type BoardResult = ReturnType<McpTestRoom["readBoard"]>;
type MapCity = Pick<SeatCity, "tile" | "property" | "income">;
type LogPage = ReturnType<McpTestRoom["readLog"]>;
type LogOptions = { limit?: number; format?: "brief" | "structured" };
const RECEIPT_LOG_LIMIT = 8;

function mapCities({ cities }: SeatBoard): readonly MapCity[] {
  return structuredClone(cities.map(({ tile, property, income }) => ({ tile, property, income })));
}

/** 为一个已授权座位保管凭证、观察进度和服务器交付的原提交。 */
export class McpSeatClient {
  readonly #credentials: RoomSeatCredentials;
  readonly #options: CallToolRequestOptions | undefined;
  readonly #submissions = new Map<string, SubmittedIntent>();
  #client: Pick<Client, "callTool">;
  #eventCursor: string | undefined;
  #map: readonly MapCity[] | undefined;
  #pending = Promise.resolve();

  constructor(
    client: Pick<Client, "callTool">,
    { roomId, seat, seatToken }: RoomSeatCredentials,
    options?: CallToolRequestOptions,
  ) {
    this.#client = client;
    this.#credentials = { roomId, seat, seatToken };
    this.#options = options;
  }

  observe(): Promise<SeatObservation> {
    return this.#run(() => this.#observe());
  }

  waitForDecision(timeoutMs?: number, signal?: AbortSignal): Promise<McpSeatDecisionReply> {
    const sharedSignal = this.#options?.signal;
    const options =
      signal === undefined
        ? this.#options
        : {
            ...this.#options,
            signal: sharedSignal === undefined ? signal : AbortSignal.any([sharedSignal, signal]),
          };
    return this.#run(async () => {
      const result = await this.#call<McpSeatDecisionReply>(
        "wait_for_decision",
        { timeoutMs },
        this.#client,
        options,
      );
      if (result.status === "waiting" || result.status === "notice") return result;
      const { decision } = result;
      if (
        result.status === "decision" &&
        decision?.status === "decision" &&
        typeof decision.decisionPoint === "string" &&
        typeof decision.decision?.kind === "string"
      )
        return result;
      if (
        result.status === "gameOver" &&
        decision?.status === "gameOver" &&
        decision.phase === "GameOver"
      )
        return result;
      throw new Error("wait_for_decision: 等待结果无效");
    });
  }

  /** 新 SDK 客户端由调用方先连接。换连接后重新读取本席摘要并建立游标。 */
  reconnect(client?: Pick<Client, "callTool">): Promise<SeatObservation> {
    return this.#run(async () => {
      const replacement = client === undefined ? this.#client : client;
      await this.#call("reconnect_seat", {}, replacement);
      this.#client = replacement;
      this.#eventCursor = undefined;
      return this.#observe();
    });
  }

  act(intent: SeatIntent, observedPoint?: string | null): Promise<McpSeatIntentResult> {
    return this.#run(async () => {
      const result = await this.#call<McpSeatIntentResult>("act_as_seat", {
        intent,
        observedPoint,
      });
      // 只有服务器交付了原提交，客户端才有重发依据。
      if (result.status === "submitted") {
        const { submission, receipt } = result;
        if (
          submission?.roomId !== this.#credentials.roomId ||
          submission.seat !== this.#credentials.seat ||
          typeof submission.submissionId !== "string" ||
          receipt?.submissionId !== submission.submissionId
        )
          throw new Error("act_as_seat: 原提交与本席或回执不匹配");
        this.#submissions.set(submission.submissionId, structuredClone(result));
      } else if (
        result.status !== "draft" &&
        (result.status !== "unavailable" || typeof result.reason !== "string")
      ) {
        throw new Error("act_as_seat: 座位意图结果无效");
      }
      return result;
    });
  }

  retrySubmission(submissionId: string): Promise<SubmissionResultMsg> {
    return this.#run(async () => {
      const { submission } = this.#knownSubmission(submissionId);
      const { receipt } = await this.#call<{ receipt: SubmissionResultMsg }>("submit_as_seat", {
        submission,
      });
      if (receipt?.submissionId !== submissionId)
        throw new Error("submit_as_seat: 重发回执对应的提交有误");
      return receipt;
    });
  }

  /** 开局后地图固定，城主、城防及各席位置仍按需从座位查询读取。 */
  readMap(): Promise<readonly MapCity[]> {
    return this.#run(async () => {
      if (this.#map === undefined) {
        const { board } = await this.#call<BoardResult>("read_board");
        this.#map = mapCities(board);
      }
      return structuredClone(this.#map);
    });
  }

  readBoard(tileIndices?: readonly number[]): Promise<BoardResult> {
    return this.#run(async () => {
      const result = await this.#call<BoardResult>("read_board", { tileIndices });
      if (tileIndices === undefined && this.#map === undefined) this.#map = mapCities(result.board);
      return result;
    });
  }

  readSeatDetails(targetSeat?: number) {
    return this.#run(() =>
      this.#call<ReturnType<McpTestRoom["readSeatDetails"]>>("read_seat_details", { targetSeat }),
    );
  }

  readLog(offset: number, options: LogOptions = {}): Promise<LogPage> {
    return this.#run(() => this.#readLog(offset, options));
  }

  readReceiptLog(
    submissionId: string,
    { limit = RECEIPT_LOG_LIMIT, format }: LogOptions = {},
  ): Promise<LogPage> {
    return this.#run(() => {
      const { receipt } = this.#knownSubmission(submissionId);
      if (!("logOffset" in receipt)) throw new Error(`提交 ${submissionId} 的回执无日志行号`);
      return this.#readLog(receipt.logOffset, { limit, format });
    });
  }

  #readLog(offset: number, { limit, format = "brief" }: LogOptions): Promise<LogPage> {
    return this.#call("read_log", { offset, limit, format });
  }

  #knownSubmission(submissionId: string): SubmittedIntent {
    const known = this.#submissions.get(submissionId);
    if (known === undefined) throw new Error(`未保存原提交 ${submissionId}`);
    return known;
  }

  async #observe(): Promise<SeatObservation> {
    let cursor = this.#eventCursor;
    let eventFromCursor: string | undefined;
    let eventGap: EventGap | null = null;
    const events: GameEvent[] = [];
    for (;;) {
      let page: ObservationPage;
      try {
        page = await this.#call<ObservationPage>("observe_seat", { eventCursor: cursor });
      } catch (error) {
        if (
          cursor === undefined ||
          !(error instanceof McpToolError) ||
          error.status !== 409 ||
          error.reasonCode !== "eventCursorExpired" ||
          error.resync !== "observe_seat"
        )
          throw error;
        page = await this.#call<ObservationPage>("observe_seat");
        eventGap = {
          reasonCode: "eventCursorExpired",
          afterCursor: cursor,
          resumedAtCursor: page.eventFromCursor,
        };
        cursor = undefined;
      }
      if (
        typeof page.eventFromCursor !== "string" ||
        typeof page.eventCursor !== "string" ||
        typeof page.hasMoreEvents !== "boolean" ||
        !Array.isArray(page.events) ||
        (cursor !== undefined && page.eventFromCursor !== cursor)
      )
        throw new Error("observe_seat: 事件分页结果无效");
      eventFromCursor ??= page.eventFromCursor;
      events.push(...page.events);
      if (!page.hasMoreEvents) {
        this.#eventCursor = page.eventCursor;
        return { ...page, events, eventFromCursor, eventGap };
      }
      if (page.eventFromCursor === page.eventCursor)
        throw new Error("observe_seat: 事件分页游标未前进");
      cursor = page.eventCursor;
    }
  }

  async #call<T>(
    tool: string,
    args: Record<string, unknown> = {},
    client: Pick<Client, "callTool"> = this.#client,
    options = this.#options,
  ): Promise<T> {
    const result = await client.callTool(
      { name: tool, arguments: { ...args, ...this.#credentials } },
      options,
    );
    return readMcpToolResult<T>(tool, result);
  }

  #run<T>(action: () => Promise<T>): Promise<T> {
    const result = this.#pending.then(action);
    // 失败由调用方处理，后续重连或观察仍可执行。
    this.#pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
