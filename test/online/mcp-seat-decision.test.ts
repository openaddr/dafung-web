import { expect, it } from "bun:test";
import assert from "node:assert/strict";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import { projectMcpSeatDecision } from "../../scripts/mcp-seat-decision";
import type { McpTestRoom } from "../../scripts/mcp-test-room";
import { McpTestRooms } from "../../scripts/mcp-test-rooms";

async function pickCapitals(room: McpTestRoom, seats: readonly RoomSeatCredentials[]) {
  for (const _ of seats) {
    const view = seats
      .map((seat) => projectMcpSeatDecision(room.observe(seat)))
      .find((view) => view.status === "decision");
    assert.ok(view?.decision.kind === "pickCapital");
    const candidate = view.decision.options.find(({ available }) => available);
    assert.ok(candidate);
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

it("继续等待同次招募时交付候选的选中与取消", async () => {
  const rooms = new McpTestRooms();
  try {
    const { credentials: host, clockToken } = rooms.create({
      seatCount: 2,
      botIdx: new Set(),
      hostConfig: { seed: 5 },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    await pickCapitals(room, [host, guest]);
    await room.advance(clockToken, AUTO_ROLL_DELAY_MS + 1);

    const { decision, decisionPoint } = decisionFor(room, guest);
    assert.equal(decision.kind, "recruitment");
    const option = decision.options.find(
      (candidate) => "index" in candidate && candidate.available,
    );
    assert.ok(option);
    const signal = new AbortController().signal;
    const waiter = room.seatWait(guest);
    const wait = () =>
      waiter.next(
        (cursor) => {
          const observation = room.observe(guest, cursor);
          return { ...observation, decision: projectMcpSeatDecision(observation) };
        },
        { timeoutMs: 0, signal },
      );
    expect(await wait()).toMatchObject({ status: "decision", decision: { decisionPoint } });
    expect(await wait()).toEqual({ status: "waiting" });
    await act(room, guest, { type: "selectRecruitment", optionId: option.id }, "draft");
    expect(await wait()).toMatchObject({
      status: "decision",
      decision: {
        decisionPoint,
        decision: { kind: "recruitment", selectedOptionId: option.id, canConfirm: true },
      },
    });
    expect(await wait()).toEqual({ status: "waiting" });
    await act(room, guest, { type: "cancel" }, "draft");
    expect(await wait()).toMatchObject({
      status: "decision",
      decision: {
        decisionPoint,
        decision: { kind: "recruitment", selectedOptionId: null, canConfirm: false },
      },
    });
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
      hostConfig: { seed: 22 },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    await pickCapitals(room, [host, guest]);

    const { board } = room.readBoard(host, [21, 0, 21]);
    expect(board.cities.map(({ tile }) => tile.index)).toEqual([0, 21]);
    expect(board.cities[1].property.id).toBe("prop-chibi");
    expect(() => room.readBoard(host, [-1])).toThrow("城格");
    expect(() => room.readBoard(host, [10_000])).toThrow("城格");

    const other = room.readSeatDetails(host, guest.seat);
    const self = room.readSeatDetails(guest, guest.seat);
    expect(other.warlords).toEqual(self.warlords);
    expect(other.warlords).toHaveLength(1);
    expect(other.warlords[0]).not.toHaveProperty("jinnangHand");
    expect(other.hand).toEqual([]);
    expect(self.hand).toContain("横征暴敛");
    expect(() => room.readSeatDetails(host, -1)).toThrow("座位");
    expect(() => room.readSeatDetails(host, 2)).toThrow("座位");
    expect(() => room.readSeatDetails({ ...host, seatToken: guest.seatToken }, guest.seat)).toThrow(
      "座位鉴权失败",
    );
  } finally {
    await rooms.close();
  }
});

it("连环计保留已定目标和返回步骤，仅让受询且未跳过反应的座位应答", async () => {
  const rooms = new McpTestRooms();
  try {
    const { credentials: host, clockToken } = rooms.create({
      seatCount: 3,
      botIdx: new Set(),
      hostConfig: { seed: 15 },
    });
    const room = rooms.get(host.roomId);
    const respondent = room.join();
    const other = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    await pickCapitals(room, [host, respondent, other]);

    expect(decisionFor(room, host).decision).toMatchObject({
      kind: "playJinnang",
      stage: "hand",
      options: expect.arrayContaining([
        {
          kind: "card",
          cardId: "连环计",
          handIndex: 1,
          available: true,
          cardText: expect.any(String),
          cardTags: ["谋"],
        },
      ]),
    });
    await act(room, host, { type: "selectCard", handIndex: 1 }, "draft");
    await act(room, host, { type: "confirm" });
    await act(room, host, { type: "toggleTarget", id: 1 }, "draft");
    await act(room, host, { type: "confirm" });
    expect(decisionFor(room, host).decision).toMatchObject({
      kind: "playJinnang",
      stage: "two-b",
      selected: { kind: "card", cardId: "连环计", handIndex: 1 },
      targets: {
        domain: "seat",
        firstSeat: { id: 1 },
        selected: [],
        candidates: expect.arrayContaining([expect.objectContaining({ id: 2, available: true })]),
      },
      canBack: true,
    });
    expect(projectMcpSeatDecision(room.observe(respondent))).not.toHaveProperty("decision");

    await act(room, host, { type: "back" });
    expect(decisionFor(room, host).decision).toMatchObject({
      stage: "two-a",
      targets: { selected: [1] },
      canConfirm: true,
    });
    await act(room, host, { type: "confirm" });
    await act(room, host, { type: "toggleTarget", id: 2 }, "draft");
    await act(room, host, { type: "confirm" });

    const response = decisionFor(room, respondent);
    assert.ok(response.decision.kind === "respondReaction");
    expect(response).toMatchObject({ activeIndex: 0, seat: 1, turnPhase: "AwaitingReaction" });
    expect(response.decision).toMatchObject({
      window: {
        kind: "jinnang",
        cardId: "连环计",
        userSeat: 0,
        targets: { kind: "seat", ids: [1, 2] },
      },
      playable: [{ cardId: "识破诡计", handIndex: 0 }],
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
      selectedHandIndex: 0,
      canConfirm: true,
      canCancel: true,
    });
    await act(room, respondent, { type: "muteReactions" });

    await act(room, host, { type: "selectCard", handIndex: 0 }, "draft");
    await act(room, host, { type: "confirm" });
    await act(room, host, { type: "toggleTarget", id: 2 }, "draft");
    await act(room, host, { type: "confirm" });
    expect(projectMcpSeatDecision(room.observe(respondent))).toMatchObject({
      status: "waiting",
      turnPhase: "AwaitingReaction",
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
      hostConfig: { seed: 22, target: 3_900 },
    });
    const room = rooms.get(host.roomId);
    const guest = room.join();
    rooms.pickMap(host, "guanzhong");
    await rooms.start(host);
    await pickCapitals(room, [host, guest]);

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
    expect(decisionFor(room, guest).own.cash).toBe(opening.own.cash + 200);
    await act(room, guest, { type: "pass" });
    await room.advance(clockToken, AUTO_ROLL_DELAY_MS);

    expect(decisionFor(room, guest).decision).toMatchObject({
      kind: "landDecision",
      landing: { tileIndex: 21, propertyId: "prop-chibi" },
      options: expect.arrayContaining([
        expect.objectContaining({ command: "buyProperty", cost: 3_000, available: true }),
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
