import { expect, it } from "bun:test";
import assert from "node:assert/strict";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { serveMcpPlayerHttp } from "../../scripts/mcp/http";
import { McpSeatClient, readMcpToolResult } from "../../scripts/mcp-seat-client";
import type { McpTestRoom } from "../../scripts/mcp/test-room";

type Observation = ReturnType<McpTestRoom["observe"]>;
type ObservedSeat = Omit<Observation, "view"> & { view: NonNullable<Observation["view"]> };
function session(url: URL, name: string) {
  const client = new Client({ name, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url);
  const options = { timeout: 5_000 };
  const request = (tool: string, args: Record<string, unknown>) =>
    client.callTool({ name: tool, arguments: args }, options);
  return {
    client,
    transport,
    request,
    connect: () => client.connect(transport, options),
    close: () => client.close(),
    async call<T>(tool: string, args: Record<string, unknown>) {
      return readMcpToolResult<T>(tool, await request(tool, args));
    },
  };
}

function player(client: ReturnType<typeof session>, credentials: RoomSeatCredentials) {
  const seat = new McpSeatClient(client.client, credentials, { timeout: 5_000 });
  const call = <T>(tool: string, args: Record<string, unknown> = {}) =>
    client.call<T>(tool, { ...credentials, ...args });
  function observed(result: Observation): ObservedSeat {
    assert.ok(result.view, `座位 ${credentials.seat} 缺少开局摘要`);
    assert.equal(result.view.seat, credentials.seat);
    assert.equal(typeof result.eventCursor, "string", "缺少事件游标");
    return { ...result, view: result.view };
  }
  return {
    seat,
    call,
    async observe(eventCursor?: string): Promise<ObservedSeat> {
      return observed(await call<Observation>("observe_seat", { eventCursor }));
    },
    async observeNext() {
      return observed(await seat.observe());
    },
    async reconnect() {
      return observed(await seat.reconnect());
    },
    async accept(intent: SeatIntent, observedPoint: string | null) {
      const result = await seat.act(intent, observedPoint);
      if (result.status !== "submitted")
        throw new Error(`${intent.type}: ${JSON.stringify(result)}`);
      expect(result.receipt.outcome).toBe("accepted");
      return result;
    },
  };
}

type Player = ReturnType<typeof player>;
type AdvanceRoomClock = (ms: number) => Promise<unknown>;

function toggleAutopilot(seat: Player, on: boolean, { view }: ObservedSeat) {
  assert.ok(view.autopilot, `座位 ${view.seat} 缺少托管代打决策点`);
  return seat.accept({ type: "setAutoPilot", on }, view.autopilot.decisionPoint);
}

function receiptForRetry({ requestId: _id, ...receipt }: SubmissionResultMsg) {
  return receipt;
}

async function currentDecision(player: Player) {
  const reply = await player.seat.waitForDecision(0);
  if (reply.status !== "decision" || reply.decision.status !== "decision")
    throw new Error(`本席缺少预期抉择，收到 ${reply.status}`);
  return reply.decision;
}

async function advanceUntil(
  seat: Player,
  advance: AdvanceRoomClock,
  ms: number,
  maxSteps: number,
  checkpoint: string,
  reached: (observation: ObservedSeat) => boolean,
) {
  let observation = await seat.observeNext();
  for (let step = 0; step < maxSteps && !reached(observation); step++) {
    if (observation.view.snapshot.isOver) break;
    await advance(ms);
    observation = await seat.observeNext();
  }
  const { turnNumber, turnPhase } = observation.view.snapshot;
  assert.ok(reached(observation), `${checkpoint} 未到达，当前是第 ${turnNumber} 回合 ${turnPhase}`);
  return observation;
}

type SeatCash = Readonly<{ guohao: string; cash: number }>;
type LedgerEntry = ReturnType<McpTestRoom["readLog"]>["entries"][number];

function expectCashLedger(
  opening: readonly SeatCash[],
  terminal: readonly SeatCash[],
  log: readonly LedgerEntry[],
): void {
  const header = log.find(({ category }) => category === "header");
  if (header === undefined || !("detail" in header)) throw new Error("对局日志缺少机读局头");
  const { startingCash } = JSON.parse(header.detail) as { startingCash: number };
  expect(opening.map(({ cash }) => cash)).toEqual(opening.map(() => startingCash));
  const reconstructed = new Map(opening.map(({ guohao }) => [guohao, startingCash]));
  expect(reconstructed.size).toBe(opening.length);
  for (const { player, amount, turn } of log) {
    if (amount === undefined) continue;
    const balance = player === null ? undefined : reconstructed.get(player);
    if (player === null || balance === undefined)
      throw new Error(`第 ${turn} 回合的现金收支缺少已知国号 (${player})`);
    reconstructed.set(player, balance + amount);
  }
  expect(Object.fromEntries(reconstructed)).toEqual(
    Object.fromEntries(terminal.map(({ guohao, cash }) => [guohao, cash])),
  );
}

async function observeIdle(seat: Player) {
  const latest = await seat.observe();
  expect(latest.events).toHaveLength(32);
  expect(latest.hasMoreEvents).toBe(false);
  const idle = await seat.observe(latest.eventCursor);
  expect(idle.events).toEqual([]);
  expect(idle.eventCursor).toBe(latest.eventCursor);
  expect(idle.view.snapshot).toEqual(latest.view.snapshot);
  expect(idle).not.toHaveProperty("details");
  expect(idle).not.toHaveProperty("warReport");
  expect(idle.view.snapshot).not.toHaveProperty("log");
  return idle.view.snapshot;
}

async function readFullLog(seat: Player, logCount: number) {
  const log: LedgerEntry[] = [];
  while (log.length < logCount) {
    const offset = log.length;
    const page = await seat.call<ReturnType<McpTestRoom["readLog"]>>("read_log", {
      offset,
      limit: 100,
      format: "structured",
    });
    const nextOffset = Math.min(offset + 100, logCount);
    expect(page).toMatchObject({ offset, nextOffset, logCount, hasMore: nextOffset < logCount });
    expect(page.entries.map((row) => row.offset)).toEqual(
      Array.from({ length: nextOffset - offset }, (_, position) => offset + position),
    );
    log.push(...page.entries);
  }
  return log;
}

// 真环回 HTTP 跑固定种子的完整对局，本地约 15 秒，默认池跳过。
it.skipIf(!process.env.DAFUNG_SLOW)(
  "四个独立 MCP HTTP 客户端接续响应窗，逐席回算关中长局的终局现金",
  async () => {
    const http = await serveMcpPlayerHttp(0);
    const clients = Array.from({ length: 4 }, (_, seat) => session(http.url, `long-game-${seat}`));
    const resumedClient = session(http.url, "long-game-resumed");
    const [hostClient, guestClient, , dianClient] = clients;
    try {
      await Promise.all(clients.map((client) => client.connect()));
      const sessionIds = clients.map(({ transport }) => transport.sessionId);
      expect(sessionIds.every((id) => typeof id === "string")).toBe(true);
      expect(new Set(sessionIds).size).toBe(4);
      const { credentials: owner, clockToken } = await hostClient.call<{
        credentials: RoomSeatCredentials;
        clockToken: string;
      }>("create_room", { seats: 4, seed: 2366, target: 10_000 });
      const { roomId } = owner;
      const credentials = [owner];
      for (const client of clients.slice(1)) {
        const { credentials: guest } = await client.call<{ credentials: RoomSeatCredentials }>(
          "join_room",
          { roomId },
        );
        expect(guest).toMatchObject({ roomId, seat: credentials.length });
        credentials.push(guest);
      }
      expect(new Set(credentials.map(({ seatToken }) => seatToken)).size).toBe(4);
      const seats = clients.map((client, seat) => player(client, credentials[seat]));
      const [host, guest, , beforeDisconnect] = seats;
      const advance = (ms: number) =>
        guestClient.call("advance_room_clock", { roomId, clockToken, ms });

      await host.call("pick_map", { mapId: "guanzhong" });
      await host.call("start_game");
      const { view } = await host.observe();
      expect(view.snapshot.players.map(({ guohao }) => guohao)).toEqual(["赵", "吴", "宋", "滇"]);
      const firstCapitalSeat = seats[view.snapshot.currentSetupPlayerIndex];
      // 齐备后再让首个选都席启用托管，以固定开局节拍。
      for (const seat of seats.filter((seat) => seat !== firstCapitalSeat))
        await toggleAutopilot(seat, true, await seat.observe());
      await toggleAutopilot(firstCapitalSeat, true, await firstCapitalSeat.observe());

      const reclaimTurn = 21;
      const marchTurn = 22;
      const beforeMarch = await advanceUntil(
        beforeDisconnect,
        advance,
        2_000,
        150,
        `第 ${reclaimTurn} 回合`,
        ({ view }) => view.snapshot.turnNumber >= reclaimTurn,
      );
      expect(beforeMarch.view.snapshot.turnNumber).toBe(reclaimTurn);
      await toggleAutopilot(beforeDisconnect, false, beforeMarch);
      const march = await advanceUntil(
        beforeDisconnect,
        advance,
        250,
        40,
        "行军响应窗",
        ({ view }) => view.reaction?.kind === "march" && view.reaction.canRespond,
      );
      const { reaction, decisionPoint } = march.view;
      assert.ok(reaction && reaction.deadlineAt !== null && decisionPoint !== null);
      expect(march.view.snapshot).toMatchObject({ turnNumber: marchTurn, activeIndex: 2 });
      expect(reaction.playable).toEqual([expect.objectContaining({ cardId: "半路杀出" })]);
      expect(reaction.deadlineAt).toBeGreaterThan(march.nowMs);

      await dianClient.transport.terminateSession();
      await dianClient.close();
      expect((await guest.observe()).room.seats[3].online).toBe(false);
      await advance(100);

      await resumedClient.connect();
      expect(resumedClient.transport.sessionId).toBeString();
      expect(sessionIds).not.toContain(resumedClient.transport.sessionId);
      await expect(resumedClient.call("observe_seat", { ...credentials[3] })).rejects.toMatchObject(
        {
          status: 409,
        },
      );
      const dian = player(resumedClient, credentials[3]);
      const resumed = await dian.reconnect();
      seats[3] = dian;
      expect(resumed.room.seats[3].online).toBe(true);
      expect(resumed.nowMs).toBe(march.nowMs + 100);
      expect(resumed.nowMs).toBeLessThan(reaction.deadlineAt);
      expect(resumed.view).toMatchObject({
        decisionPoint,
        reaction: {
          kind: "march",
          canRespond: true,
          deadlineAt: reaction.deadlineAt,
          playable: reaction.playable,
        },
      });

      const response = await currentDecision(dian);
      expect(response).toMatchObject({
        decisionPoint,
        activeIndex: 2,
        decision: {
          kind: "respondReaction",
          window: { kind: "march" },
          deadlineAt: reaction.deadlineAt,
          playable: [{ cardId: "半路杀出" }],
        },
      });
      const pass = await dian.accept({ type: "pass" }, response.decisionPoint);
      expect(pass.submission).toMatchObject({
        decisionPoint,
        cmd: { type: "respondReaction", seat: 3, use: false },
      });
      const answered = await dian.observe(resumed.eventCursor);
      expect(
        answered.events.filter((event) => event.kind === "reactionAnswered" && event.seat === 3),
      ).toMatchObject([{ turn: marchTurn, use: false }]);
      expect(await dian.seat.retrySubmission(pass.submission.submissionId)).toEqual(
        receiptForRetry(pass.receipt),
      );
      expect((await dian.observe(answered.eventCursor)).events).toEqual([]);
      await toggleAutopilot(dian, true, answered);

      const terminal = await advanceUntil(
        dian,
        advance,
        2_000,
        600,
        "终局",
        ({ view }) => view.snapshot.phase === "GameOver",
      );
      expect(terminal.events.find(({ kind }) => kind === "gameOver")).toMatchObject({
        reason: "TargetNetWorth",
      });
      const end = await observeIdle(dian);
      const { winner, turnNumber, winReason, phase } = end;
      const victor = end.players.find(({ id }) => id === winner);
      assert.ok(victor);
      expect(victor.netWorth).toBeGreaterThanOrEqual(end.targetNetWorth);
      const victory = { winner, phase, winReason, turnNumber };
      for (const seat of seats) {
        const peer = (await seat.observe()).view.snapshot;
        expect(peer).toMatchObject(victory);
        expect(peer.players).toEqual(end.players);
        expect(await seat.seat.waitForDecision(0)).toMatchObject({
          status: "gameOver",
          decision: victory,
        });
      }
      const log = await readFullLog(guest, end.logCount);
      expect(log.at(-1)).toMatchObject({
        turn: turnNumber,
        player: victor.guohao,
        category: "final",
      });
      expectCashLedger(view.snapshot.players, end.players, log);
      await seats[terminal.room.host].call("dismiss_room");
    } finally {
      await Promise.all([
        ...clients.map((client) => client.close()),
        resumedClient.close(),
        http.close(),
      ]);
    }
  },
  30_000,
);
