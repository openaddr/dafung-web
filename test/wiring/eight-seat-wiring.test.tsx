import { expect, it, spyOn } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armLanding,
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { grantIncomeCity, unownedRoute, unownedRouteTo } from "../city-route";
import { openHeadlessTestRoom, openMemoryTestRoom } from "../online/headless-player-room";
import { loseAcceptedReceipt } from "../online/receipt-loss";
import { eventFrame, isReceipt } from "../online/seat-frames";
import { takeTreasures } from "../treasure-deck";

const modes = ["单机", "联机"] as const;
async function eightSeatRoom<T>(
  mode: (typeof modes)[number],
  prepare: (g: GameEngine) => T,
  seats: number[],
) {
  const room =
    mode === "单机"
      ? await openMemoryTestRoom(prepare, { seatCount: 8 })
      : await openHeadlessTestRoom([], prepare, { seatCount: 8 });
  const players = seats.map((seat) => new HeadlessPlayer(room.id, seat));
  const rejoin = () => {
    if ("restart" in room) room.restart();
    else room.disconnect();
    return Promise.all(players.map(room.connect));
  };
  return { room, players, rejoin };
}

// 关中图首、末两席交易，第二席旁观，结算后接手出牌。
function visit(g: GameEngine, cash: number) {
  const [start, city] = unownedRouteTo(g, 2, "郡");
  const [edict, seal] = takeTreasures(g, "带血的诏书", "传国玉玺");
  for (const seat of g.players.keys()) giveJinnang(g, seat, []);
  giveTreasure(g, 7, [edict]);
  giveTreasure(g, 0, [seal]);
  setCash(g, 7, 3000);
  setCash(g, 0, cash);
  grantProperty(g, 7, city.propertyId, 1);
  armPhase(g, { round: 8, turnNumber: 57, activeIndex: 0, turnPhase: "Roll" });
  armFirstTrend(g, "百业兴旺");
  setJinnangPiles(g, ["急行令", "急行令", "布防", "修缮"], []);
  placePlayer(g, 0, start.index);
  pinDice(g, "march", [1]);
  expect(g.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  return { edict, seal, city };
}

for (const mode of modes) {
  it.each(["足额", "变卖付清", "认破产"])(
    `八席${mode}百业兴旺%s，归座后由下一席出牌`,
    async (outcome) => {
      const prepare = (g: GameEngine) => visit(g, outcome === "足额" ? 800 : 100);
      const { room, players, rejoin } = await eightSeatRoom(mode, prepare, [7, 0, 1]);
      const [seller, buyer, next] = players;
      const { edict, seal, city } = room.scenario!;
      const bankrupt = outcome === "认破产";
      const settled = outcome === "变卖付清";
      function checkSettlement() {
        expect(next.view.jinnang!.canPass).toBe(true);
        for (const player of players) {
          const { snapshot, interactive } = player.view;
          expect(snapshot).toMatchObject({ pendingDebt: null, decisionOwner: next.seat });
          expect(interactive).toBe(player === next);
          const owner = snapshot.players[seller.seat];
          const guest = snapshot.players[buyer.seat];
          expect(owner).toMatchObject({
            cash: bankrupt ? 3100 : 3800,
            treasures: bankrupt ? [{ id: seal.id }] : [],
            jinnangHandCount: bankrupt ? 0 : 2,
            jinnangHand: player === seller && !bankrupt ? ["修缮", "布防"] : [],
          });
          expect(owner.properties).toContainEqual(
            expect.objectContaining({ propertyId: city.propertyId, level: 2 }),
          );
          if (bankrupt) {
            expect(guest).toMatchObject({
              cash: 0,
              isBankrupt: true,
              capitalIndex: -1,
              treasures: [],
            });
          } else {
            expect(guest).toMatchObject({ cash: settled ? 500 : 0, isBankrupt: false });
            expect(guest.treasures.map((t) => t.id)).toEqual(
              settled ? [edict.id] : [seal.id, edict.id],
            );
          }
        }
      }
      try {
        const [, buyerWire] = await Promise.all(players.map(room.connect));
        expect(seller.act({ type: "chooseTreasureMode", mode: "fair" }).status).toBe("draft");
        expect(buyer.act({ type: "confirm" }).status).toBe("unavailable");
        expect(next.view.decisionPoint).toBeNull();
        expect(seller.act({ type: "confirm" }).status).toBe("submitted");
        if (outcome !== "足额") {
          for (const player of players) {
            await player.readUntil(eventFrame("treasureReserved"), "托管待付");
            const { snapshot, interactive } = player.view;
            expect(snapshot.pendingDebt).toMatchObject({
              reservedTreasureId: edict.id,
              mode: "fair",
              amount: 800,
              creditor: snapshot.players[7].id,
            });
            expect(interactive).toBe(player === buyer);
            expect(snapshot.players[7]).toMatchObject({
              cash: 3000,
              treasures: [],
              jinnangHandCount: 0,
            });
          }
          if (settled) {
            expect(
              buyer.act({ type: "addBankruptcyAsset", asset: { kind: "treasure", id: seal.id } })
                .status,
            ).toBe("draft");
            // 提交已进本席待发箱，尚未到房间。首帧仍是原债务，随后才重发并交割。
            using dropped = spyOn(buyerWire, "sendRaw").mockImplementationOnce(() =>
              buyerWire.close(),
            );
            expect(buyer.act({ type: "confirm" }).status).toBe("submitted");
            await buyerWire.waitClosed(2000);
            expect(buyer.act({ type: "confirm" }).status).toBe("unavailable");
            const retry = await room.connect(buyer);
            expect(retry.frames[0]).toMatchObject({
              type: "snapshot",
              pendingDebt: { reservedTreasureId: edict.id },
            });
            expect(await retry.waitFor(isReceipt, "原笔清偿重发", 2000)).toMatchObject({
              outcome: "accepted",
              submissionId: JSON.parse(dropped.mock.calls[0][0]).submission.submissionId,
            });
          } else expect(buyer.act({ type: "declareBankruptcy" }).status).toBe("submitted");
        }
        for (const player of players) {
          const { events } = await player.readUntil(eventFrame("turnStarted"), "交易结束后换席");
          if (bankrupt) {
            expect(events.find((e) => e.kind === "playerBankrupt")).toMatchObject({
              seat: 0,
              creditorSeat: 7,
              sweptCash: 100,
              treasureCount: 1,
            });
            expect(events.find((e) => e.kind === "treasureReturnedToDeck")).toMatchObject({
              treasure: { id: edict.id },
            });
            expect(events.some((e) => e.kind === "treasureTraded")).toBe(false);
          } else {
            if (settled)
              expect(events.find((e) => e.kind === "assetLiquidated")).toMatchObject({
                seat: 0,
                asset: { kind: "treasure", id: seal.id },
                amount: 1200,
              });
            const delivery = events.filter(
              (e) =>
                e.kind === "treasureTraded" ||
                (e.kind === "jinnangDrawn" && e.origin === "trend-trade"),
            );
            expect(delivery).toMatchObject([
              {
                kind: "treasureTraded",
                sellerSeat: 7,
                buyerSeat: 0,
                price: 800,
                treasureId: edict.id,
                fromReserve: settled,
              },
              { kind: "jinnangDrawn", seat: 7, count: 2 },
            ]);
            if (player !== seller) expect(delivery[1]).not.toHaveProperty("cardIds");
          }
        }
        checkSettlement();
        await rejoin();
        checkSettlement();
        expect(next.act({ type: "pass" }).status).toBe("submitted");
        expect((await next.readUntil(isReceipt, "结束出牌")).outcome).toBe("accepted");
      } finally {
        await room.close();
      }
    },
  );
}

// 单独开富甲天下。第八轮两席各守一县，第二笔守城收益把首席送上目标线。
function contest(g: GameEngine) {
  armPhase(g, { round: 7, turnNumber: 56, activeIndex: 7, turnPhase: "AwaitingDecision" });
  armFirstTrend(g, "富甲天下");
  setCash(g, 0, 14850);
  setCash(g, 7, 14000);
  expect(g.submitCommand({ type: "endDecision" })).toBeUndefined();
  grantIncomeCity(g, 0, "县");
  grantIncomeCity(g, 7, "县");
  armPhase(g, { activeIndex: 7, turnNumber: 64, turnPhase: "AwaitingDecision" });
  expect(g.submitCommand({ type: "endDecision" })).toBeUndefined();
  for (const seat of g.players.keys())
    giveJinnang(g, seat, seat === 0 || seat === 7 ? ["略胜一筹"] : []);
  const [land] = unownedRoute(g, 1);
  armPhase(g, { activeIndex: 7, turnNumber: 72, turnPhase: "AwaitingDecision" });
  placePlayer(g, 7, land.index);
  armLanding(g, { kind: "PropertyAvailable", propertyId: land.propertyId });
  pinDice(g, "duel", [6, 5]);
}

it.each(modes)(
  "八席%s富甲天下同分锁榜，短断沿用拼点应答，末席领奖反超后重发不重领",
  async (mode) => {
    const { room, players, rejoin } = await eightSeatRoom(mode, contest, [0, 7, 3]);
    const [leader, challenger, observer] = players;
    try {
      await Promise.all(players.map(room.connect));
      expect(observer.view.snapshot.trendContest).toMatchObject({
        phase: "active",
        scores: [75, 0, 0, 0, 0, 0, 0, 75],
      });
      expect(challenger.act({ type: "chooseLand", command: "endDecision" }).status).toBe(
        "submitted",
      );
      expect((await challenger.readUntil(isReceipt, "末席放弃购地")).outcome).toBe("accepted");
      for (const player of players) {
        await player.readUntil(eventFrame("reactionOpened"), "轮末同分拼点");
        const { snapshot } = player.view;
        expect(snapshot.trend).toBeNull();
        expect(snapshot.trendContest).toMatchObject({
          phase: "finished",
          leadingSeats: [0, 7],
          scores: [150, 0, 0, 0, 0, 0, 0, 150],
          winnerSeat: null,
        });
        expect(snapshot.players[0].cash).toBe(15000);
        expect(snapshot.winner).toBeNull();
      }
      const deadline = leader.view.reactionDeadlineAt;
      expect(challenger.act({ type: "confirm" }).status).toBe("submitted");
      expect((await challenger.readUntil(isReceipt, "略胜一筹")).outcome).toBe("accepted");
      if ("advance" in room) {
        expect(deadline).toBe(room.now() + 1000);
        await room.advance(375);
      }
      const wires = await rejoin();
      if ("advance" in room) {
        expect(wires[0].snapshot!.reactionTiming!.remainingMs).toBe(625);
        expect(leader.view.reactionDeadlineAt).toBe(deadline);
      }
      expect(challenger.view.snapshot.pendingReaction!.answers).toMatchObject([
        { seat: 7, use: true },
      ]);
      expect(challenger.act({ type: "pass" }).status).toBe("unavailable");
      for (const p of [leader, observer])
        expect(p.view.snapshot.pendingReaction!.answers).toEqual([]);
      expect(observer.view.decisionPoint).toBeNull();
      expect(leader.act({ type: "pass" }).status).toBe("submitted");
      for (const player of players) {
        const { events } = await player.readUntil(eventFrame("duelResolved"), "拼点揭晓");
        expect(events.find((e) => e.kind === "duelResolved")).toMatchObject({
          sides: [
            { seat: 0, roll: 6 },
            { seat: 7, roll: 5, bonus: 2 },
          ],
          winnerSeat: 7,
        });
        const { snapshot, contestPrize, decisionOptions } = player.view;
        expect(snapshot.trendContest).toMatchObject({ winnerSeat: 7 });
        expect(snapshot.players[7].cash).toBe(14150);
        expect(snapshot.winner).toBeNull();
        expect(contestPrize !== null).toBe(player === challenger);
        if (player !== challenger) expect(decisionOptions).toBeUndefined();
      }
      expect(challenger.act({ type: "selectContestPrize", index: 0 }).status).toBe("draft");
      const saved = await loseAcceptedReceipt(room, wires, () =>
        challenger.act({ type: "confirm" }),
      );
      await rejoin();
      expect(await challenger.readUntil(isReceipt, "重发领奖")).toEqual(saved);
      for (const player of players) {
        const { snapshot, decisionPoint } = player.view;
        expect(snapshot.trendContest!.scores[7]).toBe(150);
        expect(snapshot.contestPrize).toEqual({ kind: "cash", cash: 1000, seat: 7 });
        expect(snapshot.players[7].cash).toBe(15150);
        expect(snapshot.winner).toBe(snapshot.players[7].id);
        expect(snapshot.trend).toBeNull();
        expect(decisionPoint).toBeNull();
      }
    } finally {
      await room.close();
    }
  },
);
