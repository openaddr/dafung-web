import { MAX_SEAT_COUNT, MIN_SEAT_COUNT } from "@dafung/core/engine/constants";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { PlayerSubmission } from "@dafung/core/protocol/wire";
import { RoomError } from "@dafung/core/room/room";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { projectMcpSeatDecision, type McpSeatDecision } from "./mcp-seat-decision";
import { MAX_MCP_SEAT_WAIT_MS, type McpSeatWaitResult } from "./mcp-seat-wait";
import { EventCursorExpired, type McpSeatNotice } from "./mcp-test-room";
import type { McpTestRooms } from "./mcp-test-rooms";

const DEFAULT_LOG_PAGE_SIZE = 32;
const MAX_LOG_PAGE_SIZE = 100;

const key = z.string().min(1);
const index = z.int().nonnegative();
const credentials = { roomId: key, seat: index, seatToken: key };
const seatIntent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("selectCapital"), tileIndex: index }),
  z.strictObject({ type: z.literal("setAutoPilot"), on: z.boolean() }),
  z.strictObject({
    type: z.literal("chooseLand"),
    command: z.enum(["buyProperty", "upgradeProperty", "endDecision"]),
  }),
  z.strictObject({ type: z.enum(["chooseRecruitment", "selectRecruitment"]), optionId: key }),
  z.strictObject({
    type: z.literal("chooseTreasureMode"),
    mode: z.enum(["skip", "fair", "premium"]),
  }),
  z.strictObject({ type: z.literal("selectTreasure"), treasureId: key }),
  z.strictObject({
    type: z.enum(["addBankruptcyAsset", "removeBankruptcyAsset"]),
    asset: z.strictObject({ kind: z.enum(["treasure", "property"]), id: key }),
  }),
  z.strictObject({ type: z.literal("selectCard"), handIndex: index }),
  z.strictObject({ type: z.literal("selectSkill"), optionId: key }),
  z.strictObject({ type: z.literal("selectSkillBook"), treasureId: key }),
  z.strictObject({ type: z.literal("selectBookLearner"), heroId: key }),
  z.strictObject({ type: z.literal("selectHeroToDismiss"), heroId: key }),
  z.strictObject({ type: z.literal("toggleTarget"), id: index }),
  z.strictObject({
    type: z.enum([
      "confirm",
      "back",
      "cancel",
      "pass",
      "muteReactions",
      "declareBankruptcy",
      "confirmHeroDismissal",
      "cancelHeroDismissal",
    ]),
  }),
]);
// SeatIntent 增加分支时，MCP 的参数声明也必须覆盖该分支。
type McpSeatIntent =
  SeatIntent extends z.output<typeof seatIntent> ? z.output<typeof seatIntent> : never;

const submissionInput = z.strictObject({
  roomId: key,
  seat: index,
  submissionId: key,
  decisionPoint: key,
  cmd: z.object({ type: key }).catchall(z.json()),
});

const createRoomInput = z
  .strictObject({
    seats: z.int().min(MIN_SEAT_COUNT).max(MAX_SEAT_COUNT),
    seed: z.int(),
    target: z.int().positive().optional(),
    guohao: key.optional(),
    bots: z.array(index).optional(),
  })
  .refine(
    ({ seats, bots }) => bots === undefined || bots.every((seat) => seat > 0 && seat < seats),
    {
      message: "bot 座位必须在房主之外的有效座位内",
      path: ["bots"],
    },
  );

function toolResult(data: object, isError = false): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    isError,
  };
}

async function reply(action: () => object | Promise<object>): Promise<CallToolResult> {
  try {
    return toolResult(await action());
  } catch (error) {
    return toolResult(
      {
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof RoomError ? { status: error.status } : {}),
        ...(error instanceof EventCursorExpired
          ? { reasonCode: "eventCursorExpired", resync: "observe_seat" }
          : {}),
      },
      true,
    );
  }
}

export type McpSeatDecisionReply = McpSeatWaitResult<McpSeatDecision, McpSeatNotice>;

function seatNotices(events: readonly GameEvent[], seat: number): McpSeatNotice[] {
  return events.filter((event): event is McpSeatNotice => {
    switch (event.kind) {
      case "peekApplied":
        return event.viewerSeat === seat;
      case "treasureTraded":
        return event.buyerSeat === seat || event.sellerSeat === seat;
      case "bankruptcySettled":
      case "bankruptcySwept":
        return event.seat === seat || event.creditor?.seat === seat;
      default:
        return false;
    }
  });
}

interface McpPlayerSession {
  assertOpen(): void;
  attachSeat(credentials: RoomSeatCredentials, disconnect: () => void): void;
}

export function createMcpPlayerServer(rooms: McpTestRooms, session?: McpPlayerSession): McpServer {
  const server = new McpServer({ name: "dafung-player", version: "1.0.0" });

  function trackSeat(credentials: RoomSeatCredentials): void {
    session?.attachSeat(
      credentials,
      rooms.get(credentials.roomId).captureSeatDisconnect(credentials),
    );
  }

  function register<Input extends Record<string, unknown>>(
    name: string,
    description: string,
    inputSchema: z.ZodType<Input>,
    action: (input: Input) => Record<string, unknown> | Promise<Record<string, unknown>>,
  ): void {
    server.registerTool(name, { description, inputSchema }, (input) =>
      reply(() =>
        rooms.run(() => {
          session?.assertOpen();
          return action(input);
        }),
      ),
    );
  }

  register("list_maps", "列出可选地图及地图编号。", z.strictObject({}), () => ({
    maps: rooms.maps,
  }));
  register(
    "create_room",
    "用固定种子创建独立测试房，取得房主席位凭证和本房间的时钟凭证。",
    createRoomInput,
    ({ seats, seed, target, bots, guohao }) => {
      const room = rooms.create({
        seatCount: seats,
        botIdx: new Set(bots),
        hostConfig: { seed, target },
        guohao,
      });
      trackSeat(room.credentials);
      return room;
    },
  );
  register(
    "join_room",
    "用房间码加入空闲真人座位，取得本席凭证。",
    z.strictObject({ roomId: key, guohao: key.optional() }),
    ({ roomId, guohao }) => {
      const credentials = rooms.get(roomId).join(guohao);
      trackSeat(credentials);
      return { credentials };
    },
  );
  register(
    "pick_map",
    "以房主权限为测试房选择地图。",
    z.strictObject({ ...credentials, mapId: key }),
    (input) => {
      rooms.pickMap(input, input.mapId);
      return { mapId: input.mapId };
    },
  );
  register(
    "start_game",
    "以房主权限开局，从正常选都开始。",
    z.strictObject(credentials),
    async (input) => {
      await rooms.start(input);
      return { roomId: input.roomId };
    },
  );
  register(
    "observe_seat",
    "读取大厅或本席当前决策、期限、回合进度和事件。省略游标读取最新一页并取得续读游标。传入 eventCursor 继续，或用原 eventFromCursor 作为起点、原 eventCursor 作为 untilEventCursor 重读区间。",
    z.strictObject({
      ...credentials,
      eventCursor: key.optional(),
      untilEventCursor: key.optional(),
    }),
    (input) => rooms.get(input.roomId).observe(input, input.eventCursor, input.untilEventCursor),
  );
  server.registerTool(
    "wait_for_decision",
    {
      description: `等待本席新的抉择、候选或权限变化、应答窗口、重要通知或终局。自动续读事件，等待上限 ${MAX_MCP_SEAT_WAIT_MS} 毫秒。timeoutMs 为 0 时即时检查。使用当前 decisionPoint 操作，permissions.decisionPoint 为 null 时丢弃旧抉择。`,
      inputSchema: z.strictObject({
        ...credentials,
        timeoutMs: index.max(MAX_MCP_SEAT_WAIT_MS).default(MAX_MCP_SEAT_WAIT_MS),
      }),
    },
    (input, { mcpReq: { signal } }) =>
      reply(async () => {
        const roomForRead = () => {
          signal.throwIfAborted();
          session?.assertOpen();
          return rooms.get(input.roomId);
        };
        const waiter = roomForRead().seatWait(input);
        return waiter.next(
          (eventCursor, readSignal) =>
            rooms.run(() => {
              readSignal.throwIfAborted();
              const room = roomForRead();
              if (room.seatWait(input) !== waiter)
                throw new RoomError(409, "本席连接已更换，请重新等待当前抉择");
              let observation;
              let eventGap: true | undefined;
              try {
                observation = room.observe(input, eventCursor);
              } catch (error) {
                if (!(error instanceof EventCursorExpired)) throw error;
                observation = room.observe(input);
                eventGap = true;
              }
              return {
                decision: projectMcpSeatDecision(observation),
                eventCursor: observation.eventCursor,
                hasMoreEvents: observation.hasMoreEvents,
                notices: seatNotices(observation.events, input.seat),
                eventGap,
              };
            }),
          { timeoutMs: input.timeoutMs, signal },
        );
      }),
  );
  register(
    "read_board",
    "读取本席所见沙盘和城池归属。传入 tileIndices 只读指定城格。",
    z.strictObject({ ...credentials, tileIndices: z.array(index).min(1).optional() }),
    (input) => rooms.get(input.roomId).readBoard(input, input.tileIndices),
  );
  register(
    "read_seat_details",
    "读取诸侯公开资料和本席手牌。传入 targetSeat 只读该座位。",
    z.strictObject({ ...credentials, targetSeat: index.optional() }),
    (input) => rooms.get(input.roomId).readSeatDetails(input, input.targetSeat),
  );
  register(
    "read_log",
    `从公开对局日志零基行号 offset 起读取一页，回执的 logOffset 使用同一行号。默认 ${DEFAULT_LOG_PAGE_SIZE} 行，最多 ${MAX_LOG_PAGE_SIZE} 行。format 选 brief 中文简报或 structured 机读明细，后续从 nextOffset 读取。`,
    z.strictObject({
      ...credentials,
      offset: index,
      limit: z.int().min(1).max(MAX_LOG_PAGE_SIZE).default(DEFAULT_LOG_PAGE_SIZE),
      format: z.enum(["brief", "structured"]).default("brief"),
    }),
    (input) => rooms.get(input.roomId).readLog(input, input.offset, input.limit, input.format),
  );
  register(
    "act_as_seat",
    "按本席视图执行玩家意图。提交后返回原提交和房间回执。",
    z.strictObject({
      ...credentials,
      intent: seatIntent,
      observedPoint: key.nullable().optional(),
    }),
    (input) => {
      const intent: McpSeatIntent = input.intent;
      return rooms.get(input.roomId).act(input, intent, input.observedPoint);
    },
  );
  register(
    "submit_as_seat",
    "发送带原决策点和提交编号的玩家提交，用于重发、验证拒绝或诊断回执。",
    z.strictObject({ ...credentials, submission: submissionInput }),
    async (input) => ({
      // 命令结构由内存座位通路的 dispatchInbound 按线上规则解析。
      receipt: await rooms.get(input.roomId).submit(input, input.submission as PlayerSubmission),
    }),
  );
  register(
    "disconnect_seat",
    "关闭本席连接，房间按现行掉线规则更新。",
    z.strictObject(credentials),
    (input) => {
      rooms.get(input.roomId).disconnect(input);
      return { seat: input.seat };
    },
  );
  register(
    "reconnect_seat",
    "凭原座位凭证连接，再省略游标调用 observe_seat，从本席摘要取得新游标。",
    z.strictObject(credentials),
    async (input) => {
      await rooms.get(input.roomId).reconnect(input, () => trackSeat(input));
      return { seat: input.seat };
    },
  );
  register(
    "dismiss_room",
    "以当前房主权限解散测试房并关闭各席连接。",
    z.strictObject(credentials),
    (input) => {
      rooms.dismiss(input);
      return { roomId: input.roomId };
    },
  );
  register(
    "advance_room_clock",
    "持本房间的时钟凭证推进测试时钟，触发正常自动动作和到期处理。",
    z.strictObject({ roomId: key, clockToken: key, ms: z.int().positive() }),
    async ({ roomId, clockToken, ms }) => ({
      nowMs: await rooms.get(roomId).advance(clockToken, ms),
    }),
  );

  return server;
}
