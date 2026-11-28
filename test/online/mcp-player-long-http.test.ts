import { expect, it } from "bun:test";
import assert from "node:assert/strict";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { PlayerSubmission, SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { serveMcpPlayerHttp } from "../../scripts/mcp-player-http";
import type { McpTestRoom } from "../../scripts/mcp-test-room";

type Observation = ReturnType<McpTestRoom["observe"]>;
type ObservedSeat = Omit<Observation, "view"> & { view: NonNullable<Observation["view"]> };
type SubmittedIntent = {
  status: "submitted";
  submission: PlayerSubmission;
  receipt: SubmissionResultMsg;
};
type IntentResult =
  | SubmittedIntent
  | { status: "draft" }
  | { status: "unavailable"; reason: string };

function session(url: URL, name: string) {
  const client = new Client({ name, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url);
  const options = { timeout: 5_000 };
  const request = (tool: string, args: Record<string, unknown>) =>
    client.callTool({ name: tool, arguments: args }, options);
  return {
    transport,
    request,
    connect: () => client.connect(transport, options),
    close: () => client.close(),
    async call<T>(tool: string, args: Record<string, unknown>) {
      const result = await request(tool, args);
      const content = result.content[0];
      if (result.isError || content?.type !== "text")
        throw new Error(`${tool}: ${JSON.stringify(result.content)}`);
      return JSON.parse(content.text) as T;
    },
  };
}

function player(client: ReturnType<typeof session>, credentials: RoomSeatCredentials) {
  const call = <T>(tool: string, args: Record<string, unknown> = {}) =>
    client.call<T>(tool, { ...credentials, ...args });
  const act = (intent: SeatIntent, observedPoint: string | null) =>
    call<IntentResult>("act_as_seat", { intent, observedPoint });
  return {
    call,
    act,
    async observe(eventCursor?: string): Promise<ObservedSeat> {
      const result = await call<Observation>("observe_seat", { eventCursor });
      assert.ok(result.view, `座位 ${credentials.seat} 缺少开局摘要`);
      assert.equal(result.view.seat, credentials.seat);
      assert.equal(
        typeof result.eventCursor,
        "string",
        `座位 ${credentials.seat} 观察缺少事件游标`,
      );
      return { ...result, view: result.view };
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

async function advanceUntil(
  seat: Player,
  advance: AdvanceRoomClock,
  ms: number,
  maxSteps: number,
  checkpoint: string,
  reached: (observation: ObservedSeat) => boolean,
) {
  let observation = await seat.observe();
  for (let step = 0; step < maxSteps && !reached(observation); step++) {
    if (observation.view.snapshot.isOver) break;
    await advance(ms);
    observation = await seat.observe();
  }
  const { turnNumber, turnPhase } = observation.view.snapshot;
  assert.ok(reached(observation), `${checkpoint} 未到达，当前是第 ${turnNumber} 回合 ${turnPhase}`);
  return observation;
}

async function settleDebt(debtor: Player, creditor: Player, owed: ObservedSeat) {
  const { bankruptcy, decisionPoint } = owed.view;
  assert.ok(bankruptcy && decisionPoint !== null);
  expect(bankruptcy.decision).toMatchObject({
    cash: 1_630,
    debt: { amount: 2_400, creditorSeat: 3 },
  });
  expect((await creditor.observe()).view.bankruptcy).toBeNull();
  const fan = { kind: "treasure", id: "pushan-21" } as const;
  const city = { kind: "property", id: "prop-linzi" } as const;
  expect(bankruptcy.decision.assets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ ...fan, price: 100 }),
      expect.objectContaining({ ...city, price: 900 }),
    ]),
  );
  const reserved = owed.events.find(
    (event) => event.kind === "treasureReserved" && event.turn === 64,
  );
  expect(reserved).toMatchObject({ seat: 3, treasureId: "lychee-3" });
  expect(bankruptcy.decision.assets.some(({ id }) => id === "lychee-3")).toBe(false);

  expect(await debtor.act({ type: "addBankruptcyAsset", asset: fan }, decisionPoint)).toEqual({
    status: "draft",
  });
  const short = await debtor.observe(owed.eventCursor);
  expect(short.view.bankruptcy).toMatchObject({ selectedValue: 100, canConfirm: false });
  expect(await debtor.act({ type: "confirm" }, decisionPoint)).toMatchObject({
    status: "unavailable",
  });
  const insufficient: PlayerSubmission = {
    roomId: owed.room.roomId,
    seat: 0,
    decisionPoint,
    submissionId: "insufficient-sale",
    cmd: { type: "confirmBankruptcySettle", assets: [fan] },
  };
  const rejected = await debtor.submit(insufficient);
  expect(rejected).toMatchObject({ outcome: "rejected", reasonCode: "invalidCandidate" });
  expect(await debtor.submit(insufficient)).toEqual(rejected);
  const stillOwed = await debtor.observe(short.eventCursor);
  expect(stillOwed.view.decisionPoint).toBe(decisionPoint);
  expect(stillOwed.view.snapshot.players[0].cash).toBe(1_630);
  expect(stillOwed.events).toEqual([]);

  expect(await debtor.act({ type: "addBankruptcyAsset", asset: city }, decisionPoint)).toEqual({
    status: "draft",
  });
  const enough = await debtor.observe(stillOwed.eventCursor);
  expect(enough.view.bankruptcy).toMatchObject({ selectedValue: 1_000, canConfirm: true });
  const confirmed = await debtor.accept({ type: "confirm" }, decisionPoint);
  const paid = await debtor.observe(enough.eventCursor);
  expect(
    paid.events
      .filter((event) => event.kind === "assetLiquidated")
      .map(({ asset, amount }) => ({ asset, amount })),
  ).toEqual([
    { asset: fan, amount: 100 },
    { asset: city, amount: 900 },
  ]);
  expect(paid.events.filter(({ kind }) => kind === "treasureTraded")).toMatchObject([
    { buyerSeat: 0, sellerSeat: 3, treasureId: "lychee-3", price: 2_400, fromReserve: true },
  ]);
  expect(paid.events.filter(({ kind }) => kind === "bankruptcySettled")).toMatchObject([
    { seat: 0, cashAfter: 230, creditor: { seat: 3, cashAfter: 5_204 } },
  ]);
  expect(paid.view.snapshot).toMatchObject({ pendingDebt: null, turnNumber: 65, activeIndex: 1 });
  expect(paid.view.snapshot.players[0]).toMatchObject({ cash: 338, isBankrupt: false });
  const { warlords } =
    await debtor.call<ReturnType<McpTestRoom["readSeatDetails"]>>("read_seat_details");
  expect(warlords[0].treasures.map(({ id }) => id)).toContain("lychee-3");
  expect(warlords[0].treasures.map(({ id }) => id)).not.toContain(fan.id);
  const { board } = await creditor.call<ReturnType<McpTestRoom["readBoard"]>>("read_board");
  expect(board.cities.find(({ property }) => property.id === city.id)).toMatchObject({
    owner: null,
  });

  expect(await debtor.submit(confirmed.submission)).toEqual(receiptForRetry(confirmed.receipt));
  const replayed = await debtor.observe(paid.eventCursor);
  expect(replayed.events).toEqual([]);
  expect(replayed.view.snapshot.players[0].cash).toBe(338);
  assert.ok("logOffset" in confirmed.receipt, "清偿回执缺少日志行号");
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
      expect(await resumedClient.request("observe_seat", { ...owner })).toMatchObject({
        isError: true,
        structuredContent: { status: 409 },
      });
      const qin = player(resumedClient, owner);
      await qin.call("reconnect_seat");
      const resumed = await qin.observe();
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

      const pass = await qin.accept({ type: "pass" }, decisionPoint);
      expect(pass.submission).toMatchObject({
        decisionPoint,
        cmd: { type: "respondReaction", seat: 0, use: false },
      });
      const answered = await qin.observe(resumed.eventCursor);
      expect(
        answered.events.filter((event) => event.kind === "reactionAnswered" && event.seat === 0),
      ).toMatchObject([{ turn: 14, use: false }]);
      expect(await qin.submit(pass.submission)).toEqual(receiptForRetry(pass.receipt));
      expect((await qin.observe(answered.eventCursor)).events).toEqual([]);
      await toggleAutopilot(qin, true, answered);

      const debt = await advanceUntil(
        qin,
        advance,
        2_000,
        600,
        "破产清算",
        ({ view }) => view.snapshot.turnPhase === "AwaitingBankruptcySettle",
      );
      expect(debt.view.snapshot).toMatchObject({ turnNumber: 64, decisionOwner: 0 });
      await toggleAutopilot(qin, false, debt);
      const settlementOffset = await settleDebt(qin, seats[3], await qin.observe());

      const late = await advanceUntil(
        qin,
        advance,
        2_000,
        600,
        "第 131 回合",
        ({ view }) => view.snapshot.turnNumber >= 131,
      );
      expect(late.view.snapshot.turnNumber).toBe(131);
      const idle = await observeIdle(qin);
      const settlementPage = await readLogPage(guest, settlementOffset, 8);
      expect(settlementPage).toMatchObject({ hasMore: true, logCount: idle.logCount });
      expect(settlementPage.entries[0]).toMatchObject({
        turn: 64,
        category: "cmd",
        detail: expect.stringContaining("confirmBankruptcySettle"),
      });
      expect(settlementPage.entries.slice(-2)).toMatchObject([
        { turn: 64, player: "秦", category: "system", amount: -2_400 },
        { turn: 64, player: "巴", category: "trade", amount: 2_400 },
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
        turnNumber: 138,
      };
      const endingCash = [5_879, 4_527, 10_037, 4_333];
      const peers = await Promise.all(seats.slice(1).map((seat) => seat.observe()));
      for (const snapshot of [end, ...peers.map(({ view }) => view.snapshot)]) {
        expect(snapshot).toMatchObject(victory);
        expect(snapshot.players.map(({ cash }) => cash)).toEqual(endingCash);
      }
      const endingPage = await readLogPage(seats[2], end.logCount - 4, 4);
      expect(endingPage).toMatchObject({ hasMore: false, logCount: end.logCount });
      expect(endingPage.entries.at(-1)).toMatchObject({
        turn: 138,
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
