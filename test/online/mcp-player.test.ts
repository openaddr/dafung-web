import { expect, it } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { readSeatDetails, SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { PlayerSubmission, SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createMcpPlayerServer } from "../../scripts/mcp/player-tools";
import { McpSeatClient, McpToolError, readMcpToolResult } from "../../scripts/mcp-seat-client";
import type { McpTestRoom } from "../../scripts/mcp/test-room";
import { McpTestRooms } from "../../scripts/mcp/test-rooms";
import { GUEST_LEVY_SEED } from "./guanzhong-opening";

type Observation = ReturnType<McpTestRoom["observe"]>;
const timeout = { timeout: 3_000 };

function toolCaller(mcp: Client) {
  return async function call<T>(name: string, args: Record<string, unknown>) {
    return readMcpToolResult<T>(name, await mcp.callTool({ name, arguments: args }, timeout));
  };
}

function stdioPlayer() {
  const root = join(import.meta.dir, "..", "..");
  const temporary = mkdtempSync(join(tmpdir(), "dafung-mcp-stdio-"));
  const mcp = new Client({ name: "dafung-player-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "scripts/mcp/stdio.ts")],
    cwd: root,
    env: { TMPDIR: temporary, TMP: temporary, TEMP: temporary },
  });
  const protocolErrors: Error[] = [];
  mcp.onerror = (error) => protocolErrors.push(error);
  return {
    mcp,
    call: toolCaller(mcp),
    connect: () => mcp.connect(transport, timeout),
    async close() {
      try {
        await mcp.close();
        return { protocolErrors, filesAfterClose: readdirSync(temporary) };
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    },
  };
}

it("MCP 经原座鉴权、意图、回执和测试房时钟从建房打到真实终局", async () => {
  const session = stdioPlayer();
  const { mcp, call } = session;
  async function observe(
    credentials: RoomSeatCredentials,
    eventCursor?: string,
    untilEventCursor?: string,
  ) {
    const result = await call<Observation>("observe_seat", {
      ...credentials,
      eventCursor,
      untilEventCursor,
    });
    const { view } = result;
    if (view === null) throw new Error(`座位 ${credentials.seat} 未收到开局摘要`);
    return { ...result, view };
  }
  function readSeats(credentials: RoomSeatCredentials) {
    return call<ReturnType<typeof readSeatDetails>>("read_seat_details", credentials);
  }
  function readLog(
    credentials: RoomSeatCredentials,
    offset: number,
    limit: number,
    format?: "brief" | "structured",
  ) {
    return call<ReturnType<McpTestRoom["readLog"]>>("read_log", {
      ...credentials,
      offset,
      limit,
      format,
    });
  }
  function act(credentials: RoomSeatCredentials, intent: SeatIntent, observedPoint: string | null) {
    return call<{ status: string; receipt?: SubmissionResultMsg; submission?: PlayerSubmission }>(
      "act_as_seat",
      { ...credentials, intent, observedPoint },
    );
  }
  async function submit(credentials: RoomSeatCredentials, submission: PlayerSubmission) {
    const { receipt } = await call<{ receipt: SubmissionResultMsg }>("submit_as_seat", {
      ...credentials,
      submission,
    });
    return receipt;
  }

  let closed;
  try {
    await session.connect();
    const { tools } = await mcp.listTools({}, timeout);
    expect(tools.map(({ name }) => name)).toContain("act_as_seat");
    const maps = await mcp.callTool({ name: "list_maps", arguments: {} }, timeout);
    expect(maps.content).toEqual([{ type: "text", text: expect.any(String) }]);
    expect(maps.structuredContent).toBeUndefined();
    expect(readMcpToolResult("list_maps", maps)).toMatchObject({
      maps: expect.arrayContaining([expect.objectContaining({ id: "guanzhong" })]),
    });
    const { credentials: host, clockToken } = await call<{
      credentials: RoomSeatCredentials;
      clockToken: string;
    }>("create_room", { seats: 2, seed: GUEST_LEVY_SEED, target: 3100 });
    const { roomId } = host;
    const { credentials: guest } = await call<{ credentials: RoomSeatCredentials }>("join_room", {
      roomId,
    });
    const players = [host, guest];
    expect(await call("observe_seat", { ...host })).toMatchObject({
      room: { roomId, host: 0, started: false, mapId: null },
      view: null,
    });
    const notHost = await mcp.callTool(
      {
        name: "pick_map",
        arguments: { ...guest, mapId: "guanzhong" },
      },
      timeout,
    );
    expect(notHost.isError).toBe(true);
    expect(notHost.content).toEqual([{ type: "text", text: expect.any(String) }]);
    expect(notHost.structuredContent).toBeUndefined();
    expect(() => readMcpToolResult("pick_map", notHost)).toThrow(McpToolError);
    await call("pick_map", { ...host, mapId: "guanzhong" });
    await call("start_game", { ...host });

    for (let index = 0; index < players.length; index++) {
      const { view } = await observe(host);
      const seat = view.snapshot.currentSetupPlayerIndex;
      const actor = players[seat];
      const observer = players[1 - seat];
      const { view: before } = await observe(actor);
      const { decisionPoint, capital } = before;
      const candidate = capital?.options.find(({ available }) => available);
      if (decisionPoint === null || candidate === undefined) throw new Error("缺少本席选都授权");
      const { view: others } = await observe(observer);
      expect(others).toMatchObject({ decisionPoint: null, interactive: false, capital: null });
      expect(others.decisionOptions).toBeUndefined();
      expect(others.snapshot.players[seat]).not.toHaveProperty("jinnangHand");
      expect(others.snapshot.players[seat]).not.toHaveProperty("properties");
      expect(others.snapshot).not.toHaveProperty("log");
      expect(others.snapshot).not.toHaveProperty("rngState");
      expect(others.snapshot).not.toHaveProperty("treasureDeck");
      expect(
        await act(actor, { type: "selectCapital", tileIndex: candidate.tileIndex }, decisionPoint),
      ).toEqual({
        status: "draft",
      });
      expect((await observe(actor)).view.capital).toMatchObject({
        selectedOption: { tileIndex: candidate.tileIndex },
        canConfirm: true,
      });
      const result = await act(actor, { type: "confirm" }, decisionPoint);
      expect(result).toMatchObject({ status: "submitted", receipt: { outcome: "accepted" } });
      if (result.submission === undefined || result.receipt === undefined)
        throw new Error("确认选都缺少原提交或回执");
      expect((await observe(observer)).view.snapshot.players[seat]).toMatchObject({
        capitalIndex: candidate.tileIndex,
        position: candidate.tileIndex,
      });
      if (index === 0) {
        if (!("logOffset" in result.receipt)) throw new Error("选都回执缺少公开行号");
        const { logOffset } = result.receipt;
        const command = await readLog(actor, logOffset, 1, "structured");
        expect(command).toMatchObject({
          offset: logOffset,
          nextOffset: logOffset + 1,
          hasMore: true,
          entries: [
            {
              offset: logOffset,
              category: "cmd",
              detail: JSON.stringify({ type: "pickCapital", seat, tileIndex: candidate.tileIndex }),
            },
          ],
        });
        const founding = await readLog(observer, command.nextOffset, 1);
        expect(founding.entries).toMatchObject([
          { offset: logOffset + 1, category: "setup", brief: expect.stringContaining("为都城") },
        ]);
        expect(founding.entries[0]).not.toHaveProperty("detail");
        expect(await submit(observer, result.submission)).toMatchObject({
          outcome: "rejected",
          reasonCode: "wrongSeat",
        });
        expect(
          await submit(actor, { ...result.submission, submissionId: "late-capital" }),
        ).toMatchObject({
          outcome: "rejected",
          reasonCode: "staleDecisionPoint",
        });
        const current = await observe(actor);
        expect(current.eventCursor).toEqual(expect.any(String));
        await expect(
          call("observe_seat", { ...observer, eventCursor: current.eventCursor }),
        ).rejects.toMatchObject({ status: 400 });
        await call("disconnect_seat", { ...actor });
        await expect(
          call("reconnect_seat", { ...actor, seatToken: observer.seatToken }),
        ).rejects.toMatchObject({ status: 401 });
        await call("reconnect_seat", { ...actor });
        await expect(
          call("observe_seat", { ...actor, eventCursor: current.eventCursor }),
        ).rejects.toMatchObject({
          status: 409,
          reasonCode: "eventCursorExpired",
          resync: "observe_seat",
        });
        const rejoined = await observe(actor);
        expect(rejoined.events).toEqual([]);
        expect(rejoined.view.snapshot.players[seat].cash).toBe(
          current.view.snapshot.players[seat].cash,
        );
        const { requestId: _requestId, ...originalReceipt } = result.receipt;
        expect(await submit(actor, result.submission)).toEqual(originalReceipt);
        expect((await readLog(actor, logOffset, 1, "structured")).entries).toEqual(command.entries);
        expect((await observe(actor)).view.snapshot.players[seat].cash).toBe(
          current.view.snapshot.players[seat].cash,
        );
      }
    }

    const { view: opening } = await observe(guest);
    // 首动席从所选都城走四步，终点须是可购的名城。
    const { cities, seats } = (await call<{ board: SeatBoard }>("read_board", guest)).board;
    const from = seats[1].capitalIndex;
    const { tile: destination, owner, property } = cities[(from + 4) % cities.length];
    expect(owner).toBeNull();
    expect(property.tier).toBe("名");
    const levy = opening.jinnang?.options.find(({ id }) => id === "横征暴敛");
    if (levy?.handIndex === undefined) throw new Error("首动席缺少横征暴敛");
    const activeHandCount = opening.snapshot.players[1].jinnangHandCount;
    const cash = opening.snapshot.players.map((p) => p.cash);
    expect((await observe(host)).view.snapshot.players[1]).toMatchObject({
      jinnangHandCount: activeHandCount,
    });
    expect((await readSeats(guest)).hand[levy.handIndex]).toBe("横征暴敛");
    expect((await readSeats(host)).warlords[1]).not.toHaveProperty("jinnangHand");
    await act(guest, { type: "selectCard", handIndex: levy.handIndex }, opening.decisionPoint);
    expect(await act(guest, { type: "confirm" }, opening.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    const { view: afterLevy } = await observe(guest);
    const levyLog = await readLog(host, opening.snapshot.logCount, 32, "structured");
    expect(levyLog.entries).toContainEqual(
      expect.objectContaining({ brief: expect.stringContaining("横征暴敛") }),
    );
    expect(levyLog.entries.map(({ category }) => category)).not.toContain("cmd");
    expect(afterLevy.snapshot.players.map((p) => p.cash)).toEqual([cash[0] - 20, cash[1] + 20]);
    expect((await readSeats(guest)).hand).toHaveLength(activeHandCount - 1);
    expect(await act(guest, { type: "pass" }, afterLevy.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    await expect(
      call("advance_room_clock", { roomId, clockToken: guest.seatToken, ms: AUTO_ROLL_DELAY_MS }),
    ).rejects.toMatchObject({ status: 403 });
    await call("advance_room_clock", { roomId, clockToken, ms: AUTO_ROLL_DELAY_MS - 1 });
    const beforeMarch = await observe(guest);
    expect(beforeMarch.view.snapshot.turnPhase).toBe("Roll");
    await call("advance_room_clock", { roomId, clockToken, ms: 1 });
    const {
      view: landing,
      events,
      eventCursor,
      eventFromCursor,
    } = await observe(guest, beforeMarch.eventCursor);
    expect(events.find(({ kind }) => kind === "marchArrived")).toMatchObject({
      seat: 1,
      tileIndex: destination.index,
      path: { from, landIndex: destination.index },
    });
    expect(landing.snapshot.lastLandOutcome?.propertyId).toBe(destination.propertyId);
    expect(landing.decisionOptions).toMatchObject({
      kind: "landDecision",
      options: expect.arrayContaining([
        { command: "buyProperty", label: expect.any(String), cost: 2300, available: true },
      ]),
    });
    expect(await observe(guest, beforeMarch.eventCursor)).toMatchObject({ events, eventCursor });
    expect((await observe(guest, eventCursor)).events).toEqual([]);
    expect((await observe(host)).view.decisionOptions).toBeUndefined();
    expect(
      await act(guest, { type: "chooseLand", command: "buyProperty" }, landing.decisionPoint),
    ).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    const repeatedMarch = await observe(guest, eventFromCursor, eventCursor);
    expect(repeatedMarch.events).toEqual(events);
    expect(repeatedMarch.view.snapshot.phase).toBe("GameOver");
    for (const observer of players) {
      const end = await observe(observer, observer.seat === guest.seat ? eventCursor : undefined);
      expect(end.view.snapshot).toMatchObject({
        phase: "GameOver",
        winner: "p0",
        winReason: "TargetNetWorth",
      });
      expect(end.view.snapshot.players[0].netWorth).toBe(3480);
      expect(end.view.snapshot.players[1].cash).toBe(1220);
      expect(end.events.find(({ kind }) => kind === "gameOver")).toMatchObject({
        seat: 0,
        reason: "TargetNetWorth",
      });
      const { board } = await call<{ board: SeatBoard }>("read_board", observer);
      expect(board.cities[destination.index].owner).toMatchObject({
        seat: 1,
        level: 1,
        defense: 40,
      });
      const { logCount } = end.view.snapshot;
      expect(await readLog(observer, logCount, 1)).toMatchObject({
        logCount,
        nextOffset: logCount,
        hasMore: false,
        entries: [],
      });
    }
    const {
      entries: [header],
    } = await readLog(host, 0, 1, "structured");
    expect(header).toMatchObject({ offset: 0, category: "header" });
    if (!("detail" in header)) throw new Error("局头缺少机读明细");
    expect(JSON.parse(header.detail)).not.toHaveProperty("seed");
  } finally {
    closed = await session.close();
  }
  expect(closed).toEqual({ protocolErrors: [], filesAfterClose: [] });
}, 10_000);

it("MCP 座位结果缺少有效的文本或等待结果时显式报错", async () => {
  expect(() =>
    readMcpToolResult("observe_seat", { content: [], structuredContent: { view: null } }),
  ).toThrow("缺少 MCP 文本负载");
  expect(() =>
    readMcpToolResult("observe_seat", { content: [{ type: "text", text: "{" }] }),
  ).toThrow("MCP 文本负载的 JSON 无效");
  expect(() =>
    readMcpToolResult("observe_seat", { content: [{ type: "text", text: "[]" }] }),
  ).toThrow("MCP 文本负载必须是 JSON 对象");

  for (const payload of [
    {},
    { status: "decision", decision: { status: "gameOver" } },
    { status: "decision", decision: { status: "decision" } },
  ]) {
    const seat = new McpSeatClient(
      {
        async callTool() {
          return { content: [{ type: "text", text: JSON.stringify(payload) }] };
        },
      },
      { roomId: "test-room", seat: 0, seatToken: "test-token" },
    );
    await expect(seat.waitForDecision(0)).rejects.toThrow("wait_for_decision: 等待结果无效");
  }
});

it("MCP 按事件分页追赶积压，过期后可从当前座位摘要续接", async () => {
  const session = stdioPlayer();
  const { call, mcp } = session;
  let closed;
  try {
    await session.connect();
    const { credentials: host, clockToken } = await call<{
      credentials: RoomSeatCredentials;
      clockToken: string;
    }>("create_room", { seats: 4, bots: [1, 2, 3], seed: 11, target: 30000 });
    const observe = (eventCursor?: string) =>
      call<Observation>("observe_seat", { ...host, eventCursor });
    const tick = (ms: number) =>
      call("advance_room_clock", { roomId: host.roomId, clockToken, ms });
    await call("pick_map", { ...host, mapId: "guanzhong" });
    await call("start_game", host);
    const catchingUp = new McpSeatClient(mcp, host, timeout);
    const recovering = new McpSeatClient(mcp, host, timeout);
    const opening = await catchingUp.observe();
    await recovering.observe();
    const tracking = new McpSeatClient(mcp, host, timeout);
    await tracking.observe();
    const eventsSinceOpening: Observation["events"] = [];
    async function advanceToEventCount(minimum: number) {
      for (let step = 0; step < 120 && eventsSinceOpening.length < minimum; step++) {
        await tick(1_000);
        const progress = await tracking.observe();
        expect(progress.eventGap).toBeNull();
        eventsSinceOpening.push(...progress.events);
        if (progress.view?.snapshot.phase === "GameOver") break;
      }
      expect(eventsSinceOpening.length).toBeGreaterThanOrEqual(minimum);
    }
    const observedPoint = opening.view?.autopilot?.decisionPoint;
    if (observedPoint === undefined) throw new Error("种子 11 缺少托管授权");
    expect(
      await call("act_as_seat", {
        ...host,
        observedPoint,
        intent: { type: "setAutoPilot", on: true },
      }),
    ).toMatchObject({ receipt: { outcome: "accepted" } });

    // 目标段的私有事件也计入本席历史。先在开局游标仍可读时追赶，再推进到过期边界。
    await advanceToEventCount(128);
    const first = await observe(opening.eventCursor);
    const second = await observe(first.eventCursor);
    const third = await observe(second.eventCursor);
    expect(second.events).toHaveLength(32);
    expect(second.hasMoreEvents).toBe(true);
    const [caughtUp, following] = await Promise.all([catchingUp.observe(), catchingUp.observe()]);
    expect(caughtUp.eventGap).toBeNull();
    expect(caughtUp.eventFromCursor).toBe(opening.eventCursor);
    expect(caughtUp.events.slice(0, 96)).toEqual([
      ...first.events,
      ...second.events,
      ...third.events,
    ]);
    expect(caughtUp.events.length).toBeGreaterThan(96);
    expect(following).toMatchObject({ events: [], eventCursor: caughtUp.eventCursor });
    // 一次推进可能跨过多页。保留追平时的最后一页，待第一页末游标过期后重读。
    const tail = await observe();
    expect(tail.events).toEqual(caughtUp.events.slice(-32));
    const tailStart = eventsSinceOpening.length - tail.events.length;
    await advanceToEventCount(289); // 第一页末之后至少又积累了 257 条事件。
    expect(eventsSinceOpening.length - tailStart).toBeLessThanOrEqual(256);
    await expect(
      call("observe_seat", { ...host, eventCursor: first.eventCursor }),
    ).rejects.toMatchObject({
      status: 409,
      reasonCode: "eventCursorExpired",
      resync: "observe_seat",
    });

    let page = await observe(tail.eventFromCursor);
    expect(page.events).toEqual(tail.events);
    const retainedEvents = [...page.events];
    for (let pageIndex = 1; pageIndex < 8 && page.hasMoreEvents; pageIndex++) {
      expect(page.events).toHaveLength(32);
      const previousCursor = page.eventCursor;
      page = await observe(previousCursor);
      expect(page.eventFromCursor).toBe(previousCursor);
      retainedEvents.push(...page.events);
    }
    expect(page.hasMoreEvents).toBe(false);
    expect(retainedEvents).toEqual(eventsSinceOpening.slice(tailStart));
    const current = await observe();
    expect(current.view!.snapshot.turnNumber).toBeGreaterThan(caughtUp.view!.snapshot.turnNumber);
    expect(current.events).toEqual(retainedEvents.slice(-current.events.length));
    expect(current.eventCursor).toBe(page.eventCursor);
    const resumed = await recovering.observe();
    expect(resumed.events).toEqual(current.events);
    expect(resumed.eventGap).toEqual({
      reasonCode: "eventCursorExpired",
      afterCursor: opening.eventCursor,
      resumedAtCursor: current.eventFromCursor,
    });
    expect(await recovering.observe()).toMatchObject({ events: [], eventGap: null });
    await call("disconnect_seat", host);
    await expect(recovering.observe()).rejects.toMatchObject({
      status: 409,
      reasonCode: undefined,
    });
  } finally {
    closed = await session.close();
  }
  expect(closed).toEqual({ protocolErrors: [], filesAfterClose: [] });
}, 10_000);

it("MCP 会话关闭后，另一会话仍可入座及解散同一间测试房", async () => {
  const rooms = new McpTestRooms();
  function session() {
    const input = new PassThrough();
    const output = new PassThrough();
    const server = serveStdio(() => createMcpPlayerServer(rooms), {
      transport: new StdioServerTransport(input, output),
    });
    const client = new Client({ name: "dafung-player-test", version: "1.0.0" });
    return {
      client,
      connect: () => client.connect(new StdioServerTransport(output, input), timeout),
      async close() {
        await server.close();
        await client.close();
      },
    };
  }

  const first = session();
  const second = session();
  try {
    await Promise.all([first.connect(), second.connect()]);
    const { credentials: host } = await toolCaller(first.client)<{
      credentials: RoomSeatCredentials;
    }>("create_room", { seats: 2, seed: 22 });
    const { roomId } = host;
    await first.close();

    const call = toolCaller(second.client);
    const { credentials: guest } = await call<{ credentials: RoomSeatCredentials }>("join_room", {
      roomId,
    });
    expect(guest).toMatchObject({ roomId, seat: 1 });
    expect(await call<{ roomId: string }>("dismiss_room", { ...host })).toEqual({ roomId });
    await expect(call("observe_seat", guest)).rejects.toMatchObject({ status: 404 });
  } finally {
    await Promise.all([first.close(), second.close()]);
    await rooms.close();
  }
});
