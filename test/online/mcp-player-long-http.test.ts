import { expect, it } from "bun:test";
import assert from "node:assert/strict";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { PlayerSubmission, SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { serveMcpPlayerHttp } from "../../scripts/mcp-player-http";
import { McpSeatClient, readMcpToolResult } from "../../scripts/mcp-seat-client";
import type { McpTestRoom } from "../../scripts/mcp-test-room";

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
  const act = (intent: SeatIntent, observedPoint: string | null) => seat.act(intent, observedPoint);
  function observed(result: Observation): ObservedSeat {
    assert.ok(result.view, `座位 ${credentials.seat} 缺少开局摘要`);
    assert.equal(result.view.seat, credentials.seat);
    assert.equal(typeof result.eventCursor, "string", "缺少事件游标");
    return { ...result, view: result.view };
  }
  return {
    seat,
    call,
    act,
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
      const result = await act(intent, observedPoint);
      if (result.status !== "submitted")
        throw new Error(`${intent.type}: ${JSON.stringify(result)}`);
      expect(result.receipt.outcome).toBe("accepted");
      return result;
    },
    async submit(submission: PlayerSubmission) {
      const { receipt } = await call<{ receipt: SubmissionResultMsg }>("submit_as_seat", {
        submission,
      });
      return receipt;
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

async function settleDebt(debtor: Player, creditor: Player, owed: ObservedSeat) {
  const { decision: bankruptcy, decisionPoint, own } = await currentDecision(debtor);
  assert.equal(bankruptcy.kind, "bankruptcy");
  expect(own.cash).toBe(2_563);
  expect(bankruptcy.debt).toMatchObject({ amount: 3_000, creditorSeat: 2 });
  expect((await creditor.observe()).view.bankruptcy).toBeNull();
  const treasureOption = bankruptcy.assets.find(({ id }) => id === "doudai-28");
  const cityOption = bankruptcy.assets.find(({ id }) => id === "prop-linzi");
  assert.ok(treasureOption && cityOption, "精简抉择缺少可变卖资产");
  expect(treasureOption).toMatchObject({ kind: "treasure", price: 100 });
  expect(cityOption).toMatchObject({ kind: "property", price: 1_620 });
  const treasure = { kind: treasureOption.kind, id: treasureOption.id };
  const city = { kind: cityOption.kind, id: cityOption.id };
  const reserved = owed.events.find(
    (event) => event.kind === "treasureReserved" && event.turn === 133,
  );
  expect(reserved).toMatchObject({ seat: 2, treasureId: "lychee-3" });
  expect(bankruptcy.assets.some(({ id }) => id === "lychee-3")).toBe(false);

  expect(await debtor.act({ type: "addBankruptcyAsset", asset: treasure }, decisionPoint)).toEqual({
    status: "draft",
  });
  const shortDecision = await currentDecision(debtor);
  expect(shortDecision.decision).toMatchObject({
    kind: "bankruptcy",
    selectedValue: 100,
    canConfirm: false,
  });
  const short = await debtor.observe(owed.eventCursor);
  expect(await debtor.act({ type: "confirm" }, shortDecision.decisionPoint)).toMatchObject({
    status: "unavailable",
  });
  const insufficient: PlayerSubmission = {
    roomId: owed.room.roomId,
    seat: 0,
    decisionPoint,
    submissionId: "insufficient-sale",
    cmd: { type: "confirmBankruptcySettle", assets: [treasure] },
  };
  const rejected = await debtor.submit(insufficient);
  expect(rejected).toMatchObject({ outcome: "rejected", reasonCode: "invalidCandidate" });
  expect(await debtor.submit(insufficient)).toEqual(rejected);
  const stillOwed = await debtor.observe(short.eventCursor);
  expect(stillOwed.view.decisionPoint).toBe(decisionPoint);
  expect(stillOwed.view.snapshot.players[0].cash).toBe(2_563);
  expect(stillOwed.events).toEqual([]);

  expect(await debtor.act({ type: "addBankruptcyAsset", asset: city }, decisionPoint)).toEqual({
    status: "draft",
  });
  const ready = await currentDecision(debtor);
  expect(ready.decision).toMatchObject({
    kind: "bankruptcy",
    selectedValue: 1_720,
    canConfirm: true,
  });
  const confirmed = await debtor.accept({ type: "confirm" }, ready.decisionPoint);
  const paid = await debtor.observeNext();
  expect(
    paid.events
      .filter((event) => event.kind === "assetLiquidated")
      .map(({ asset, amount }) => ({ asset, amount })),
  ).toEqual([
    { asset: treasure, amount: 100 },
    { asset: city, amount: 1_620 },
  ]);
  expect(paid.events.filter(({ kind }) => kind === "treasureTraded")).toMatchObject([
    { buyerSeat: 0, sellerSeat: 2, treasureId: "lychee-3", price: 3_000, fromReserve: true },
  ]);
  expect(paid.events.filter(({ kind }) => kind === "bankruptcySettled")).toMatchObject([
    { seat: 0, cashAfter: 1_283, creditor: { seat: 2, cashAfter: 8_239 } },
  ]);
  expect(paid.view.snapshot).toMatchObject({ pendingDebt: null, turnNumber: 134, activeIndex: 1 });
  expect(paid.view.snapshot.players[0]).toMatchObject({ cash: 1_617, isBankrupt: false });
  expect(await debtor.seat.waitForDecision(0)).toMatchObject({
    status: "notice",
    notices: expect.arrayContaining([
      expect.objectContaining({ kind: "treasureTraded", treasureId: "lychee-3" }),
      expect.objectContaining({ kind: "bankruptcySettled", seat: 0 }),
    ]),
  });
  const { warlords } = await debtor.seat.readSeatDetails(0);
  expect(warlords).toHaveLength(1);
  expect(warlords[0].treasures.map(({ id }) => id)).toContain("lychee-3");
  expect(warlords[0].treasures.map(({ id }) => id)).not.toContain(treasure.id);
  const cityTile = (await creditor.seat.readMap()).find(({ property }) => property.id === city.id);
  assert.ok(cityTile, "地图缺少变卖的城格");
  const { board } = await creditor.seat.readBoard([cityTile.tile.index]);
  expect(board.cities).toMatchObject([{ property: { id: city.id }, owner: null }]);

  expect(await debtor.seat.retrySubmission(confirmed.submission.submissionId)).toEqual(
    receiptForRetry(confirmed.receipt),
  );
  const replayed = await debtor.observeNext();
  expect(replayed.events).toEqual([]);
  expect(replayed.view.snapshot.players[0].cash).toBe(1_617);
  assert.ok("logOffset" in confirmed.receipt, "清偿回执缺少日志行号");
  const brief = await debtor.seat.readReceiptLog(confirmed.submission.submissionId);
  expect(brief.offset).toBe(confirmed.receipt.logOffset);
  expect(brief.entries).toHaveLength(8);
  expect(brief.entries[0]).not.toHaveProperty("detail");
  await toggleAutopilot(debtor, true, replayed);
  return confirmed.receipt.logOffset;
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

async function readLogPage(seat: Player, offset: number, limit: number) {
  const page = await seat.call<ReturnType<McpTestRoom["readLog"]>>("read_log", {
    offset,
    limit,
    format: "structured",
  });
  expect(page).toMatchObject({ offset, nextOffset: offset + limit });
  expect(page.entries.map((row) => row.offset)).toEqual(
    Array.from({ length: limit }, (_, position) => offset + position),
  );
  return page;
}

// 真环回 HTTP 跑固定种子的完整对局，本地约 15 秒，默认池跳过。
it.skipIf(!process.env.DAFUNG_SLOW)(
  "四个独立 MCP HTTP 客户端接续反应窗，完成关中长局",
  async () => {
    const http = await serveMcpPlayerHttp(0);
    const clients = Array.from({ length: 4 }, (_, seat) => session(http.url, `long-game-${seat}`));
    const resumedClient = session(http.url, "long-game-resumed");
    const [hostClient, guestClient] = clients;
    try {
      await Promise.all(clients.map((client) => client.connect()));
      const sessionIds = clients.map(({ transport }) => transport.sessionId);
      expect(sessionIds.every((id) => typeof id === "string")).toBe(true);
      expect(new Set(sessionIds).size).toBe(4);
      const { credentials: owner, clockToken } = await hostClient.call<{
        credentials: RoomSeatCredentials;
        clockToken: string;
      }>("create_room", { seats: 4, seed: 11, target: 10_000 });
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
      const [host, guest] = seats;
      const advance = (ms: number) =>
        guestClient.call("advance_room_clock", { roomId, clockToken, ms });

      await host.call("pick_map", { mapId: "guanzhong" });
      await host.call("start_game");
      const { view } = await host.observe();
      expect(view.snapshot.players.map(({ guohao }) => guohao)).toEqual(["秦", "魏", "交", "巴"]);
      const firstCapitalSeat = seats[view.snapshot.currentSetupPlayerIndex];
      // 齐备后再让首个选都席启用托管，以固定开局节拍。
      for (const seat of seats.filter((seat) => seat !== firstCapitalSeat))
        await toggleAutopilot(seat, true, await seat.observe());
      await toggleAutopilot(firstCapitalSeat, true, await firstCapitalSeat.observe());

      const turn14 = await advanceUntil(
        host,
        advance,
        2_000,
        150,
        "第 14 回合",
        ({ view }) => view.snapshot.turnNumber >= 14,
      );
      expect(turn14.view.snapshot.turnNumber).toBe(14);
      await toggleAutopilot(host, false, turn14);
      const march = await advanceUntil(
        host,
        advance,
        250,
        40,
        "行军反应窗",
        ({ view }) => view.reaction?.kind === "march" && view.reaction.canRespond,
      );
      const { reaction, decisionPoint } = march.view;
      assert.ok(reaction && reaction.deadlineAt !== null && decisionPoint !== null);
      expect(march.view.snapshot).toMatchObject({ turnNumber: 14, activeIndex: 1 });
      expect(reaction.playable).toEqual([expect.objectContaining({ cardId: "半路杀出" })]);
      expect(reaction.deadlineAt).toBeGreaterThan(march.nowMs);

      await hostClient.transport.terminateSession();
      await hostClient.close();
      expect((await guest.observe()).room.seats[0].online).toBe(false);
      await advance(100);

      await resumedClient.connect();
      expect(resumedClient.transport.sessionId).toBeString();
      expect(sessionIds).not.toContain(resumedClient.transport.sessionId);
      await expect(resumedClient.call("observe_seat", { ...owner })).rejects.toMatchObject({
        status: 409,
      });
      const qin = player(resumedClient, owner);
      const resumed = await qin.reconnect();
      expect(resumed.room.seats[0].online).toBe(true);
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

      const response = await currentDecision(qin);
      expect(response).toMatchObject({
        decisionPoint,
        activeIndex: 1,
        decision: {
          kind: "respondReaction",
          window: { kind: "march" },
          deadlineAt: reaction.deadlineAt,
          playable: [{ cardId: "半路杀出" }],
        },
      });
      const pass = await qin.accept({ type: "pass" }, response.decisionPoint);
      expect(pass.submission).toMatchObject({
        decisionPoint,
        cmd: { type: "respondReaction", seat: 0, use: false },
      });
      const answered = await qin.observe(resumed.eventCursor);
      expect(
        answered.events.filter((event) => event.kind === "reactionAnswered" && event.seat === 0),
      ).toMatchObject([{ turn: 14, use: false }]);
      expect(await qin.seat.retrySubmission(pass.submission.submissionId)).toEqual(
        receiptForRetry(pass.receipt),
      );
      expect((await qin.observe(answered.eventCursor)).events).toEqual([]);
      await toggleAutopilot(qin, true, answered);

      const late = await advanceUntil(
        qin,
        advance,
        2_000,
        600,
        "第 131 回合",
        ({ view }) => view.snapshot.turnNumber >= 131,
      );
      expect(late.view.snapshot.turnNumber).toBe(131);
      await observeIdle(qin);
      const debt = await advanceUntil(
        qin,
        advance,
        2_000,
        40,
        "破产清算",
        ({ view }) => view.snapshot.turnPhase === "AwaitingBankruptcySettle",
      );
      expect(debt.view.snapshot).toMatchObject({ turnNumber: 133, decisionOwner: 0 });
      await toggleAutopilot(qin, false, debt);
      const settlementOffset = await settleDebt(qin, seats[2], await qin.observe());
      const settlementPage = await readLogPage(guest, settlementOffset, 8);
      expect(settlementPage.hasMore).toBe(true);
      expect(settlementPage.entries[0]).toMatchObject({
        turn: 133,
        category: "cmd",
        detail: expect.stringContaining("confirmBankruptcySettle"),
      });
      expect(settlementPage.entries.slice(-2)).toMatchObject([
        { turn: 133, player: "秦", category: "system", amount: -3_000 },
        { turn: 133, player: "交", category: "trade", amount: 3_000 },
      ]);

      const terminal = await advanceUntil(
        qin,
        advance,
        2_000,
        100,
        "终局",
        ({ view }) => view.snapshot.phase === "GameOver",
      );
      expect(terminal.events.find(({ kind }) => kind === "gameOver")).toMatchObject({
        reason: "TargetNetWorth",
      });
      const end = await observeIdle(qin);
      const victory = {
        winner: "p2",
        phase: "GameOver",
        winReason: "TargetNetWorth",
        turnNumber: 137,
      };
      const endingCash = [2_241, 5_223, 10_045, 7_327];
      const peers = await Promise.all(seats.slice(1).map((seat) => seat.observe()));
      for (const snapshot of [end, ...peers.map(({ view }) => view.snapshot)]) {
        expect(snapshot).toMatchObject(victory);
        expect(snapshot.players.map(({ cash }) => cash)).toEqual(endingCash);
      }
      const finalReplies = await Promise.all(
        [qin, ...seats.slice(1)].map(({ seat }) => seat.waitForDecision(0)),
      );
      for (const reply of finalReplies)
        expect(reply).toMatchObject({ status: "gameOver", decision: victory });
      const endingPage = await readLogPage(seats[2], end.logCount - 4, 4);
      expect(endingPage).toMatchObject({ hasMore: false, logCount: end.logCount });
      expect(endingPage.entries.at(-1)).toMatchObject({
        turn: 137,
        player: "交",
        category: "final",
      });
      const connected = [qin, ...seats.slice(1)];
      await connected[terminal.room.host].call("dismiss_room");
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
