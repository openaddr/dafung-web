import { expect, it } from "bun:test";
import type { TileDef } from "@dafung/core/engine/board";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { TREASURES } from "@dafung/core/engine/treasures";
import {
  submissionMsg,
  type EventBatchMsg,
  type PlayerSubmission,
  type SnapshotMsg,
} from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import type { OnlineClient } from "../../scripts/online-client";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom, type TestRoom } from "./headless-player-room";
import { eventFrame, isReceipt } from "./seat-frames";

type TreasureVisit = {
  city: TileDef;
  room: TestRoom;
  players: HeadlessPlayer[];
  sockets: OnlineClient[];
  landings: EventBatchMsg[];
};

function prepareTreasureVisit(engine: GameEngine, visitorCash: number, tier: "郡" | "县") {
  const treasure = (id: string) => ({
    ...TREASURES.find((item) => item.id === id)!,
    id: `${id}-0`,
  });
  giveTreasure(engine, 0, [treasure("hat"), treasure("edict")]);
  giveTreasure(engine, 1, []);
  setCash(engine, 0, 3000);
  setCash(engine, 1, visitorCash);
  const [start, city] = unownedRoute(
    engine,
    2,
    ([, tile]) => engine.catalog.get(tile.propertyId)!.tier === tier,
  );
  grantProperty(engine, 0, city.propertyId, 1);
  setDefense(engine, 0, city.propertyId, 7);
  placePlayer(engine, 1, start.index);
  placePlayer(engine, 2, start.index);
  giveJinnang(engine, 0, []);
  giveJinnang(engine, 1, ["军情密探"]);
  giveJinnang(engine, 2, ["军情密探"]);
  setJinnangPiles(engine, [], []);
  armPhase(engine, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  pinDice(engine, "march", [1, 1]);
  return city;
}

async function withTreasureVisit(
  check: (visit: TreasureVisit) => Promise<void>,
  visitorCash = 6500,
  tier: "郡" | "县" = "郡",
): Promise<void> {
  const room = await openHeadlessTestRoom([], (engine) =>
    prepareTreasureVisit(engine, visitorCash, tier),
  );
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const visitor = players[1];
  try {
    const sockets = await Promise.all(players.map(room.connect));
    expect(visitor.act({ type: "pass" })).toEqual({ status: "submitted" });
    expect(await visitor.readUntil(isReceipt, "结束出牌回执")).toMatchObject({
      outcome: "accepted",
    });
    await room.advance(AUTO_ROLL_DELAY_MS + 2);
    const landings = await Promise.all(
      players.map((player) => player.readUntil(eventFrame("landingResolved"), "落格交涉")),
    );
    await check({ room, players, sockets, landings, city: room.scenario! });
  } finally {
    for (const player of players) player.close();
    await room.close();
  }
}

async function verifyOwnerAccess({
  city,
  room,
  players,
  sockets,
  landings,
}: TreasureVisit): Promise<void> {
  const [owner, visitor] = players;
  const [ownerSocket, visitorSocket] = sockets;
  const visit = { propertyId: city.propertyId, ownerIdx: owner.seat };
  for (const batch of landings) {
    const landing = batch.events.find((event) => event.kind === "landingResolved")!;
    expect(landing.treasureVisitor).toEqual(visit);
    expect(batch.progress.treasureVisitor).toEqual(visit);
  }
  expect(landings[0].decisionPoint).toEqual(expect.any(String));
  const { choices } = landings[0].decisionDetails;
  expect(choices.map(({ id }) => id)).toEqual(["fair", "premium", "decline"]);
  expect(choices.every(({ available }) => available)).toBe(true);
  expect(landings[0].decisionOptions).toMatchObject({
    kind: "treasureOwner",
    tileIndex: city.index,
    visitorSeat: 1,
    modes: ["skip", "fair", "premium"],
    fairUpgradesCity: true,
    candidates: [
      { id: "hat-0", guidePrice: 100, premiumPrice: 400 },
      { id: "edict-0", guidePrice: 800, premiumPrice: 1100 },
    ],
  });
  for (const landing of landings.slice(1)) {
    expect(landing.decisionDetails.choices).toEqual([]);
    expect(landing.decisionPoint).toBeNull();
    expect(landing.decisionOptions).toBeUndefined();
  }
  expect(visitor.view.snapshot).toMatchObject({
    activeIndex: 1,
    turnPhase: "AwaitingTreasureOwner",
    decisionOwner: 0,
  });
  expect(visitor.view.snapshot.players[0].treasures.map(({ id }) => id)).toEqual([
    "hat-0",
    "edict-0",
  ]);
  const attemptedTrade = {
    roomId: room.id,
    seat: owner.seat,
    submissionId: "城主交涉",
    decisionPoint: landings[0].decisionPoint!,
    cmd: { type: "resolveTreasureOwner", action: { type: "fair", treasureId: "edict-0" } },
  } satisfies PlayerSubmission;
  visitorSocket.sendRaw(submissionMsg({ ...attemptedTrade, seat: visitor.seat }));
  expect(await visitor.readUntil(isReceipt, "越席交涉拒绝")).toMatchObject({
    outcome: "rejected",
    reasonCode: "wrongSeat",
  });
  ownerSocket.sendRaw(
    submissionMsg({
      ...attemptedTrade,
      cmd: { type: "resolveTreasureOwner", action: { type: "fair", treasureId: "seal-0" } },
    }),
  );
  expect(await owner.readUntil(isReceipt, "未持有珍宝拒绝")).toMatchObject({
    outcome: "rejected",
    reasonCode: "invalidCandidate",
  });
  ownerSocket.sendRaw(
    '{"type":"cmd","cmd":{"type":"resolveTreasureOwner","action":{"type":"fair","treasureId":"edict-0"}},"requestId":100}',
  );
  expect(await owner.readUntil((message) => message.type === "error", "旧入口拒绝")).toEqual({
    type: "error",
    error: "expected {type:'submit',submission:...}",
  });
  expect(owner.view.decisionPoint).toBe(attemptedTrade.decisionPoint);
}

it.each([
  ["公道买卖", "fair", 800, 2, 7],
  ["坐地起价", "premium", 1100, 1, 7],
  ["不交易", "skip", 0, 1, 7],
] as const)(
  "%s由城主提交，访客从事件看到结算与换席",
  async (label, mode, price, level, defense) => {
    await withTreasureVisit(async (visit) => {
      const { room, players, city } = visit;
      const [owner] = players;
      if (mode === "fair") await verifyOwnerAccess(visit);
      const chosen = owner.act({ type: "chooseTreasureMode", mode });
      if (mode === "skip") {
        expect(chosen).toEqual({ status: "submitted" });
      } else {
        expect(chosen).toEqual({ status: "draft" });
        expect(owner.act({ type: "selectTreasure", treasureId: "edict-0" })).toEqual({
          status: "draft",
        });
        expect(owner.view.snapshot.players[0].cash).toBe(3000);
        expect(owner.act({ type: "confirm" })).toEqual({ status: "submitted" });
      }
      expect(await owner.readUntil(isReceipt, `${label}回执`)).toMatchObject({
        outcome: "accepted",
      });
      await room.advance(1);

      for (const player of players) {
        const settled = await player.readUntil(
          (message): message is EventBatchMsg =>
            message.type === "events" &&
            message.events.some((event) => event.kind === "turnStarted" && event.turn === 2),
          "交涉结束换席",
        );
        const traded = settled.events.filter((event) => event.kind === "treasureTraded");
        if (mode === "skip")
          expect(settled.events.filter(({ kind }) => kind === "treasureTradeSkipped")).toEqual([
            {
              kind: "treasureTradeSkipped",
              seat: 0,
              propertyId: city.propertyId,
              turn: 1,
              round: 1,
            },
          ]);
        expect(traded).toEqual(
          mode === "skip"
            ? []
            : [
                expect.objectContaining({
                  buyerSeat: 1,
                  sellerSeat: 0,
                  treasureId: "edict-0",
                  mode,
                  price,
                }),
              ],
        );
        const { snapshot } = player.view;
        expect(snapshot).toMatchObject({ activeIndex: 2, turnNumber: 2, treasureVisitor: null });
        expect(snapshot.players[0].cash).toBe(3000 + price);
        expect(snapshot.players[1].cash).toBe(6500 - price);
        expect(snapshot.players[0].treasures.map(({ id }) => id)).toEqual(
          mode === "skip" ? ["hat-0", "edict-0"] : ["hat-0"],
        );
        expect(snapshot.players[1].treasures.map(({ id }) => id)).toEqual(
          mode === "skip" ? [] : ["edict-0"],
        );
        expect(snapshot.players[0].properties).toContainEqual(
          expect.objectContaining({ propertyId: city.propertyId, level, defense }),
        );
      }
    });
  },
);

it("公道买卖挂债托管，访客破产后下笔仍预选已受理的方式，确认才出售", async () => {
  await withTreasureVisit(async ({ room, players, city }) => {
    const [owner, visitor] = players;
    owner.act({ type: "chooseTreasureMode", mode: "fair" });
    owner.act({ type: "selectTreasure", treasureId: "edict-0" });
    expect(owner.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await owner.readUntil(isReceipt, "欠款交易回执")).toMatchObject({ outcome: "accepted" });
    await room.advance(1);
    for (const player of players) {
      const reserved = await player.readUntil(eventFrame("treasureReserved"), "挂债托管");
      expect(reserved.events.some((event) => event.kind === "treasureTraded")).toBe(false);
      if (player !== visitor) expect(reserved.decisionOptions).toBeUndefined();
      const { snapshot: debt } = player.view;
      expect(debt).toMatchObject({
        activeIndex: 1,
        turnNumber: 1,
        decisionOwner: 1,
        pendingDebt: {
          amount: 800,
          creditor: debt.players[0].id,
          reservedTreasureId: "edict-0",
          mode: "fair",
        },
      });
      expect(debt.players[0].cash).toBe(3000);
      expect(debt.players[1].cash).toBe(200);
      expect(debt.players[0].treasures.map(({ id }) => id)).toEqual(["hat-0"]);
      expect(debt.players[1].treasures).toEqual([]);
      expect(debt.players[0].properties).toContainEqual(
        expect.objectContaining({ propertyId: city.propertyId, level: 2, defense: 7 }),
      );
    }
    const debt = await visitor.readUntil(
      (message): message is SnapshotMsg =>
        message.type === "snapshot" && message.turnPhase === "AwaitingBankruptcySettle",
      "清算状态",
    );
    expect(debt.decisionOptions).toMatchObject({
      kind: "bankruptcy",
      debt: { amount: 800, creditorSeat: 0 },
    });
    expect(debt).not.toHaveProperty("escrowTreasure");
    expect(visitor.act({ type: "declareBankruptcy" })).toEqual({ status: "submitted" });
    expect(await visitor.readUntil(isReceipt, "访客破产回执")).toMatchObject({
      outcome: "accepted",
    });
    await room.advance(1);
    const next = players[2];
    await next.readUntil(eventFrame("turnStarted"), "破产后换席");
    expect(next.act({ type: "pass" })).toEqual({ status: "submitted" });
    expect(await next.readUntil(isReceipt, "第二位访客结束出牌")).toMatchObject({
      outcome: "accepted",
    });
    await room.advance(AUTO_ROLL_DELAY_MS + 2);
    await owner.readUntil(
      (message) => message.type === "events" && message.decisionOptions?.kind === "treasureOwner",
      "下一席到达已升级的城",
    );
    expect(owner.view.treasure).toMatchObject({
      mode: "fair",
      selectedTreasure: { id: "hat-0", guidePrice: 100, premiumPrice: 550 },
      canConfirm: true,
    });
    expect(owner.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(owner.act({ type: "confirm" }).status).toBe("unavailable");
    expect(await owner.readUntil(isReceipt, "第二笔交易回执")).toMatchObject({
      outcome: "accepted",
    });
    await room.advance(1);
    const settled = await owner.readUntil(eventFrame("treasureTraded"), "第二笔珍宝交割");
    expect(settled.events.filter(({ kind }) => kind === "treasureTraded")).toMatchObject([
      { buyerSeat: 2, sellerSeat: 0, price: 100, treasureId: "hat-0" },
    ]);
  }, 200);
});

it("县城正常开放珍宝交易，同一笔成交重发只交割一次", async () => {
  await withTreasureVisit(
    async ({ room, players, sockets, landings, city }) => {
      const [owner] = players;
      const [ownerSocket] = sockets;
      for (const [seat, landing] of landings.entries()) {
        expect(
          landing.events.filter(({ kind }) =>
            ["treasureExplored", "landingResolved"].includes(kind),
          ),
        ).toMatchObject([{ kind: "landingResolved", turnPhase: "AwaitingTreasureOwner" }]);
        expect(players[seat].view.snapshot.players[1].treasures).toEqual([]);
      }
      expect(landings[0].decisionOptions).toMatchObject({
        kind: "treasureOwner",
        tileIndex: city.index,
        fairUpgradesCity: true,
      });
      for (const landing of landings.slice(1)) expect(landing.decisionOptions).toBeUndefined();

      const decisionPoint = landings[0].decisionPoint!;
      expect(owner.act({ type: "selectTreasure", treasureId: "edict-0" })).toEqual({
        status: "draft",
      });
      expect(owner.view.treasure?.canConfirm).toBe(false);
      expect(owner.act({ type: "chooseTreasureMode", mode: "premium" })).toEqual({
        status: "draft",
      });
      owner.close();
      await ownerSocket.waitClosed(1000);
      const returningSocket = await room.connect(owner);
      expect(owner.view.treasure).toMatchObject({
        mode: "premium",
        selectedTreasure: { id: "edict-0", premiumPrice: 900 },
        canConfirm: true,
      });
      expect(owner.act({ type: "chooseTreasureMode", mode: "fair" })).toEqual({ status: "draft" });
      expect(owner.view.treasure?.selectedTreasure?.id).toBe("edict-0");
      expect(owner.act({ type: "confirm" })).toEqual({ status: "submitted" });
      const receipt = await owner.readUntil(isReceipt, "成交回执");
      expect(receipt.outcome).toBe("accepted");
      returningSocket.sendRaw(
        submissionMsg(
          {
            roomId: room.id,
            seat: owner.seat,
            submissionId: receipt.submissionId,
            decisionPoint,
            cmd: { type: "resolveTreasureOwner", action: { type: "fair", treasureId: "edict-0" } },
          },
          receipt.requestId,
        ),
      );
      expect(await returningSocket.waitFor(isReceipt, "重发原成交回执", 5000)).toEqual(receipt);
      await room.advance(1);
      for (const player of players) {
        const settled = await player.readUntil(eventFrame("turnStarted"), "成交后换席");
        expect(settled.events.filter(({ kind }) => kind === "treasureTraded")).toEqual([
          expect.objectContaining({
            buyerSeat: 1,
            sellerSeat: 0,
            treasureId: "edict-0",
            price: 800,
          }),
        ]);
        const [seller, buyer] = player.view.snapshot.players;
        expect(seller.cash).toBe(3800);
        expect(buyer.cash).toBe(5700);
        expect(buyer.treasures.map(({ id }) => id)).toEqual(["edict-0"]);
        expect(seller.treasures.map(({ id }) => id)).toEqual(["hat-0"]);
        expect(seller.properties).toContainEqual(
          expect.objectContaining({ propertyId: city.propertyId, level: 2 }),
        );
      }
    },
    6500,
    "县",
  );
});
