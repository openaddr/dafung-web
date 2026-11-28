import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_SEAT_COUNT, MIN_SEAT_COUNT } from "@dafung/core/engine/constants";
import { entryFromFile } from "@dafung/core/engine/map-source";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { PlayerSubmission } from "@dafung/core/protocol/wire";
import { RoomError } from "@dafung/core/room/room";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { createBuiltinMapLoader, readMapCatalog } from "../apps/server/src/map-files";
import { FileRoomPersistence } from "../apps/server/src/room-persistence";
import { McpTestRoom } from "./mcp-test-room";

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
  z.strictObject({ type: z.literal("chooseRecruitment"), optionId: key }),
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

function toolResult(data: Record<string, unknown>, isError = false): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
    isError,
  };
}

serveStdio(() => {
  const server = new McpServer({ name: "dafung-player", version: "1.0.0" });
  const mapsDir = resolve(
    process.env.MAPS_DIR ??
      dirname(fileURLToPath(import.meta.resolve("@dafung/core/maps/index.json"))),
  );
  const maps = readMapCatalog(mapsDir).map(entryFromFile);
  const mapIds = new Set(maps.map(({ id }) => id));
  const loadMap = createBuiltinMapLoader(mapsDir);
  const directory = mkdtempSync(join(tmpdir(), "dafung-mcp-"));
  const persistence = new FileRoomPersistence(directory);
  const rooms = new Map<string, McpTestRoom>();
  let pending: Promise<unknown> = Promise.resolve();

  function room(id: string): McpTestRoom {
    const found = rooms.get(id);
    if (found === undefined) throw new RoomError(404, "房间不存在");
    return found;
  }

  function register<Input extends Record<string, unknown>>(
    name: string,
    description: string,
    inputSchema: z.ZodType<Input>,
    action: (input: Input) => Record<string, unknown> | Promise<Record<string, unknown>>,
  ): void {
    server.registerTool(name, { description, inputSchema }, (input) => {
      // 并发工具调用按序处理，草选、回执、断线与推进测试时钟共用同一顺序。
      const result = pending.then(async () => {
        try {
          return toolResult(await action(input));
        } catch (error) {
          return toolResult(
            {
              error: error instanceof Error ? error.message : String(error),
              ...(error instanceof RoomError ? { status: error.status } : {}),
            },
            true,
          );
        }
      });
      pending = result;
      return result;
    });
  }

  register("list_maps", "列出可选地图及地图编号。", z.strictObject({}), () => ({ maps }));
  register(
    "create_room",
    "用固定种子创建独立测试房，取得房主席位凭证和本房间的时钟凭证。",
    createRoomInput,
    ({ seats, seed, target, bots, guohao }) => {
      const created = new McpTestRoom(persistence, {
        seatCount: seats,
        botIdx: new Set(bots),
        hostConfig: { seed, target },
        guohao,
      });
      rooms.set(created.host.roomId, created);
      return { credentials: created.host, clockToken: created.clockToken };
    },
  );
  register(
    "join_room",
    "用房间码加入空闲真人座位，取得本席凭证。",
    z.strictObject({ roomId: key, guohao: key.optional() }),
    ({ roomId, guohao }) => ({ credentials: room(roomId).join(guohao) }),
  );
  register(
    "pick_map",
    "以房主权限为测试房选择地图。",
    z.strictObject({ ...credentials, mapId: key }),
    (input) => {
      room(input.roomId).pickMap(input, input.mapId, mapIds);
      return { mapId: input.mapId };
    },
  );
  register(
    "start_game",
    "以房主权限开局，从正常选都开始。",
    z.strictObject(credentials),
    async (input) => {
      await room(input.roomId).start(input, loadMap);
      return { roomId: input.roomId };
    },
  );
  register(
    "observe_seat",
    "读取大厅或本席视图、选项、期限和本席新到的事件。details 可附沙盘、诸侯详情和战报。",
    z.strictObject({ ...credentials, details: z.boolean().optional() }),
    (input) => room(input.roomId).observe(input, input.details === true),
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
      return room(input.roomId).act(input, intent, input.observedPoint);
    },
  );
  register(
    "submit_as_seat",
    "发送带原决策点和提交编号的玩家提交，用于重发、验证拒绝或诊断回执。",
    z.strictObject({ ...credentials, submission: submissionInput }),
    async (input) => ({
      // 命令结构由内存座位通路的 dispatchInbound 按线上规则解析。
      receipt: await room(input.roomId).submit(input, input.submission as PlayerSubmission),
    }),
  );
  register(
    "disconnect_seat",
    "关闭本席连接，房间按现行掉线规则更新。",
    z.strictObject(credentials),
    (input) => {
      room(input.roomId).disconnect(input);
      return { seat: input.seat };
    },
  );
  register(
    "reconnect_seat",
    "凭原座位凭证连接，随后从本席收到的摘要继续。",
    z.strictObject(credentials),
    async (input) => {
      await room(input.roomId).reconnect(input);
      return { seat: input.seat };
    },
  );
  register(
    "dismiss_room",
    "以当前房主权限解散测试房并关闭各席连接。",
    z.strictObject(credentials),
    (input) => {
      room(input.roomId).dismiss(input);
      rooms.delete(input.roomId);
      return { roomId: input.roomId };
    },
  );
  register(
    "advance_room_clock",
    "持本房间的时钟凭证推进测试时钟，触发正常自动动作和到期处理。",
    z.strictObject({ roomId: key, clockToken: key, ms: z.int().positive() }),
    async ({ roomId, clockToken, ms }) => ({ nowMs: await room(roomId).advance(clockToken, ms) }),
  );

  server.server.onclose = () => {
    void pending.then(() => {
      for (const room of rooms.values()) room.close();
      rmSync(directory, { recursive: true, force: true });
    });
  };
  return server;
});
