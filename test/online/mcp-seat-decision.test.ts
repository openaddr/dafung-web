import { expect, it, spyOn } from "bun:test";
import assert from "node:assert/strict";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import type { ServerMsg, SnapshotMsg } from "@dafung/core/protocol/wire";
import * as transport from "@dafung/core/room/memory-transport";
import { MAP } from "../../scripts/engine-helpers";
import { projectMcpSeatDecision } from "../../scripts/mcp/seat-decision";
import type { McpTestRoom } from "../../scripts/mcp/test-room";
import { McpTestRooms } from "../../scripts/mcp/test-rooms";
import { GUEST_LEVY_SEED } from "./guanzhong-opening";

async function pickCapitals(
  room: McpTestRoom,
  seats: readonly RoomSeatCredentials[],
  accept: (seat: number, index: number, capitals: readonly number[]) => boolean = () => true,
) {
  const capitals: number[] = [];
  for (const _ of seats) {
    const view = seats
      .map((seat) => projectMcpSeatDecision(room.observe(seat)))
      .find((view) => view.status === "decision");
    assert.ok(view?.decision.kind === "pickCapital");
    const candidate = view.decision.options.find(
      ({ available, tileIndex }) => available && accept(view.seat, tileIndex, capitals),
    );
    assert.ok(candidate);
    capitals[view.seat] = candidate.tileIndex;
    const actor = seats[view.seat];
    await room.act(
      actor,
      { type: "selectCapital", tileIndex: candidate.tileIndex },
      view.decisionPoint,
    );
    expect(await room.act(actor, { type: "confirm" }, view.decisionPoint)).toMatchObject({
      status: "submitted",
      receipt: { outcome: "accepted" },
    });
  }
  return capitals;
}

function decisionFor(room: McpTestRoom, seat: RoomSeatCredentials) {
  const view = projectMcpSeatDecision(room.observe(seat));
  assert.equal(view.status, "decision");
  return view;
}

async function act(
  room: McpTestRoom,
  seat: RoomSeatCredentials,
  intent: SeatIntent,
  expected: "draft" | "submitted" = "submitted",
) {
  const { decisionPoint } = decisionFor(room, seat);
  const result = await room.act(seat, intent, decisionPoint);
  expect(result).toMatchObject(
    expected === "draft"
      ? { status: expected }
      : { status: expected, receipt: { outcome: "accepted" } },
  );
}

it("公开日志断档时读日志明确报错，仍可选都，原座重连后恢复完整分页", async () => {
  using links = spyOn(transport, "createMemorySocketPair");
  const rooms = new McpTestRooms();
  try {
    const { credentials: host } = rooms.create({
      seatCount: 2,
      botIdx: new Set(),
      hostConfig: { seed: GUEST_LEVY_SEED },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    const result = links.mock.results[guest.seat];
    assert.equal(result.type, "return");
    const link = result.value;
    let opening: SnapshotMsg | undefined;
    link.client.onMessage((raw) => {
      const frame = JSON.parse(raw) as ServerMsg;
      if (frame.type === "snapshot") opening = frame;
    });
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    assert.ok(opening);
    const { logCount, log } = opening;
    link.host.send(
      JSON.stringify({
        ...opening,
        logOffset: logCount + 1,
        logCount: logCount + 2,
        log: log.slice(-1),
      }),
    );
    expect(() => room.readLog(guest, 0, 100, "structured")).toThrow("reconnect_seat");
    await pickCapitals(room, [host, guest]);
    expect(() => room.readLog(guest, 0, 100, "brief")).toThrow("reconnect_seat");
    await room.reconnect(guest);
    expect(room.readLog(guest, 0, 100, "structured")).toEqual(
      room.readLog(host, 0, 100, "structured"),
    );
  } finally {
    await rooms.close();
  }
});

it("只向有权选都的座位交付候选、草选和确认步骤", async () => {
  const rooms = new McpTestRooms();
  try {
    const { credentials: host } = rooms.create({
      seatCount: 2,
      botIdx: new Set(),
      hostConfig: { seed: 22 },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    expect(projectMcpSeatDecision(room.observe(host))).toEqual({
      status: "waiting",
      phase: "Lobby",
      decisionPoint: null,
    });

    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    const seats = [host, guest];
    const views = seats.map((seat) => projectMcpSeatDecision(room.observe(seat)));
    const actor = views.find((view) => view.status === "decision");
    assert.ok(actor?.decision.kind === "pickCapital");
    const waiting = views[1 - actor.seat];
    expect(waiting).toMatchObject({ status: "waiting", phase: "Setup", decisionPoint: null });
    expect(waiting).not.toHaveProperty("decision");
    expect(actor).not.toHaveProperty("room");
    expect(actor).not.toHaveProperty("events");
    expect(actor).not.toHaveProperty("snapshot");

    const candidate = actor.decision.options.find(({ available }) => available);
    assert.ok(candidate);
    const player = seats[actor.seat];
    expect(
      await room.act(
        player,
        { type: "selectCapital", tileIndex: candidate.tileIndex },
        actor.decisionPoint,
      ),
    ).toEqual({ status: "draft" });
    expect(projectMcpSeatDecision(room.observe(player))).toMatchObject({
      decision: { kind: "pickCapital", selectedTileIndex: candidate.tileIndex, canConfirm: true },
    });
    expect(await room.act(player, { type: "confirm" }, actor.decisionPoint)).toMatchObject({
      status: "submitted",
      receipt: { outcome: "accepted" },
    });
    expect(projectMcpSeatDecision(room.observe(seats[1 - player.seat]))).toMatchObject({
      status: "decision",
      decision: { kind: "pickCapital" },
    });
  } finally {
    await rooms.close();
  }
});

it("两席轮首同时获得选项，先确认的席位等待且另一席可持原授权提交", async () => {
  const rooms = new McpTestRooms();
  try {
    const { credentials: host, clockToken } = rooms.create({
      seatCount: 2,
      botIdx: new Set(),
      hostConfig: { seed: 323 },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    // 首动席有两张冲车、修缮和随机应变。两都相距超过三格，全场满防且无技能可换，直接行军。
    await pickCapitals(
      room,
      [host, guest],
      (seat, index, capitals) =>
        seat === guest.seat || MAP.board.distance(index, capitals[guest.seat]) > 3,
    );
    await room.advance(clockToken, AUTO_ROLL_DELAY_MS + 1);
    await act(room, guest, { type: "chooseLand", command: "endDecision" });
    await act(room, host, { type: "pass" });
    await room.advance(clockToken, AUTO_ROLL_DELAY_MS + 1);
    await act(room, host, { type: "chooseLand", command: "endDecision" });

    const first = decisionFor(room, host);
    const second = decisionFor(room, guest);
    assert.equal(first.decision.kind, "roundSkillDraft");
    assert.equal(second.decision.kind, "roundSkillDraft");
    const [candidate] = first.decision.candidates;
    for (const text of [candidate.id, candidate.name, candidate.desc])
      expect(typeof text).toBe("string");
    const waiter = room.seatWait(host);
    const signal = new AbortController().signal;
    const observeDraft = () =>
      waiter.next(
        (cursor) => {
          const observation = room.observe(host, cursor);
          return { ...observation, decision: projectMcpSeatDecision(observation) };
        },
        { timeoutMs: 0, signal },
      );
    expect(await observeDraft()).toMatchObject({
      status: "decision",
      decision: { decisionPoint: first.decisionPoint },
    });
    await act(room, host, { type: "selectRoundSkill", skillId: candidate.id }, "draft");
    expect(await observeDraft()).toMatchObject({
      status: "decision",
      decision: { decision: { selectedSkillId: candidate.id, canConfirm: true } },
    });
    await act(room, host, { type: "confirm" });
    expect(projectMcpSeatDecision(room.observe(host))).toMatchObject({
      status: "waiting",
      decisionPoint: null,
      confirmedRoundSkillId: candidate.id,
    });
    expect(decisionFor(room, guest)).toEqual(second);
    expect(room.readSeatDetails(guest, host.seat).warlords[0].heldSkills).toHaveLength(0);

    const otherId = second.decision.candidates[0].id;
    await room.act(guest, { type: "selectRoundSkill", skillId: otherId }, second.decisionPoint);
    expect(await room.act(guest, { type: "confirm" }, second.decisionPoint)).toMatchObject({
      status: "submitted",
      receipt: { outcome: "accepted" },
    });
    expect(room.readSeatDetails(guest, host.seat).warlords[0].heldSkills).toMatchObject([
      { skillId: candidate.id },
    ]);
  } finally {
    await rooms.close();
  }
});

it("按城格和座位查询，只交付命中的城况和可见诸侯资料", async () => {
  const rooms = new McpTestRooms();
  try {
    const { credentials: host } = rooms.create({
      seatCount: 2,
      botIdx: new Set(),
      hostConfig: { seed: 34_526 },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    await pickCapitals(room, [host, guest]);

    const last = MAP.board.tiles.at(-1)!;
    const { board } = room.readBoard(host, [last.index, 0, last.index]);
    expect(board.cities.map(({ tile }) => tile.index)).toEqual([0, last.index]);
    expect(board.cities[1].property.id).toBe(last.propertyId);
    expect(() => room.readBoard(host, [-1])).toThrow("城格");
    expect(() => room.readBoard(host, [10_000])).toThrow("城格");

    const other = room.readSeatDetails(host, guest.seat);
    const self = room.readSeatDetails(guest, guest.seat);
    expect(other.warlords).toEqual(self.warlords);
    expect(other.warlords).toHaveLength(1);
    expect(other.warlords[0]).not.toHaveProperty("jinnangHand");
    expect(other.hand).toEqual([]);
    expect(self.hand).toEqual(["窃玉偷香", "投石", "投石", "修缮"]);
    expect(() => room.readSeatDetails(host, -1)).toThrow("座位");
    expect(() => room.readSeatDetails(host, 2)).toThrow("座位");
    expect(() => room.readSeatDetails({ ...host, seatToken: guest.seatToken }, guest.seat)).toThrow(
      "座位鉴权失败",
    );
  } finally {
    await rooms.close();
  }
});

it("兵粮寸断同一决策点保留草选目标，只有被锦囊指向的持牌席可以应答", async () => {
  const rooms = new McpTestRooms();
  try {
    const { credentials: host, clockToken } = rooms.create({
      seatCount: 3,
      botIdx: new Set(),
      // 两名对手都有识破，首动席在兵粮寸断和临阵磨枪后只剩反应牌。
      hostConfig: { seed: 2_378_558 },
    });
    const room = rooms.get(host.roomId);
    const respondent = room.join();
    const other = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    await pickCapitals(room, [host, respondent, other]);
    expect(room.readSeatDetails(other, other.seat).hand).toContain("识破诡计");

    expect(decisionFor(room, host).decision).toMatchObject({
      kind: "playJinnang",
      stage: "hand",
      options: expect.arrayContaining([
        {
          kind: "card",
          cardId: "兵粮寸断",
          handIndex: 1,
          available: true,
          cardText: expect.any(String),
          cardTags: ["谋"],
        },
      ]),
    });
    await act(room, host, { type: "selectCard", handIndex: 1 }, "draft");
    await act(room, host, { type: "confirm" });
    const targetPoint = decisionFor(room, host).decisionPoint;
    await act(room, host, { type: "toggleTarget", id: 1 }, "draft");
    expect(decisionFor(room, host).decision).toMatchObject({
      kind: "playJinnang",
      stage: "target",
      selected: { kind: "card", cardId: "兵粮寸断", handIndex: 1 },
      targets: {
        domain: "seat",
        min: 1,
        max: 1,
        selected: [1],
        candidates: expect.arrayContaining([
          expect.objectContaining({ id: 0, available: false }),
          expect.objectContaining({ id: 2, available: true }),
        ]),
      },
      canConfirm: true,
    });
    expect(projectMcpSeatDecision(room.observe(respondent))).not.toHaveProperty("decision");

    expect(decisionFor(room, host).decisionPoint).toBe(targetPoint);
    await act(room, host, { type: "confirm" });

    const response = decisionFor(room, respondent);
    assert.ok(response.decision.kind === "respondReaction");
    expect(response).toMatchObject({ activeIndex: 0, seat: 1, turnPhase: "AwaitingReaction" });
    expect(response.decision).toMatchObject({
      window: {
        kind: "jinnang",
        cardId: "兵粮寸断",
        userSeat: 0,
        targets: { kind: "seat", ids: [1] },
      },
      playable: [{ cardId: "识破诡计", handIndex: 0 }],
      selectedHandIndex: 0,
      canConfirm: true,
      canCancel: true,
    });
    expect(response.decision.window).not.toHaveProperty("queriedBySeat");
    expect(projectMcpSeatDecision(room.observe(other))).toMatchObject({
      status: "waiting",
      decisionPoint: null,
    });
    const nowMs = await room.advance(clockToken, 100);
    expect(response.decision.deadlineAt).toBeGreaterThan(nowMs);
    await act(room, respondent, { type: "selectCard", handIndex: 0 }, "draft");
    expect(decisionFor(room, respondent).decision).toMatchObject({
      deadlineAt: response.decision.deadlineAt,
      selectedHandIndex: null,
      canConfirm: false,
      canCancel: false,
    });
    await act(room, respondent, { type: "pass" });

    // 打出临阵磨枪后只剩识破诡计和半路杀出，直接进入掷骰阶段。
    await act(room, host, { type: "selectCard", handIndex: 1 }, "draft");
    await act(room, host, { type: "confirm" });
    expect(projectMcpSeatDecision(room.observe(respondent))).toMatchObject({
      status: "waiting",
      turnPhase: "Roll",
      decisionPoint: null,
    });
  } finally {
    await rooms.close();
  }
});

it("本席仅凭抉择完成无目标出牌与购地，并读取真实终局", async () => {
  const rooms = new McpTestRooms();
  try {
    const { credentials: host, clockToken } = rooms.create({
      seatCount: 2,
      botIdx: new Set(),
      hostConfig: { seed: 783, target: 3_100 },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    // 本局首摇五步，选择前方五格是县城的都城。
    const capitals = await pickCapitals(
      room,
      [host, guest],
      (seat, index) =>
        seat !== guest.seat || MAP.catalog.get(MAP.board.at(index + 5).propertyId)!.tier === "县",
    );
    const destination = MAP.board.at(capitals[guest.seat] + 5);
    const opening = decisionFor(room, guest);
    assert.ok(opening.decision.kind === "playJinnang" && opening.decision.stage === "hand");
    const levy = opening.decision.options.find(
      (option) => option.kind === "card" && option.cardId === "横征暴敛",
    );
    assert.ok(levy?.kind === "card");
    await act(room, guest, { type: "selectCard", handIndex: levy.handIndex }, "draft");
    expect(decisionFor(room, guest).decision).toMatchObject({
      stage: "hand",
      confirmAction: "playCard",
      canConfirm: true,
    });
    await act(room, guest, { type: "confirm" });
    expect(decisionFor(room, guest).own.cash).toBe(opening.own.cash + 20);
    await act(room, guest, { type: "pass" });
    await room.advance(clockToken, AUTO_ROLL_DELAY_MS);

    expect(decisionFor(room, guest).decision).toMatchObject({
      kind: "landDecision",
      landing: { tileIndex: destination.index, propertyId: destination.propertyId },
      options: expect.arrayContaining([
        expect.objectContaining({ command: "buyProperty", cost: 1_500, available: true }),
      ]),
    });
    await act(room, guest, { type: "chooseLand", command: "buyProperty" });
    const terminal = projectMcpSeatDecision(room.observe(host));
    expect(terminal).toMatchObject({
      status: "gameOver",
      phase: "GameOver",
      winner: "p0",
      winReason: "TargetNetWorth",
      decisionPoint: null,
    });
    expect(terminal).not.toHaveProperty("decision");
  } finally {
    await rooms.close();
  }
});
