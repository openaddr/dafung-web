import { expect, it } from "bun:test";
import {
  armFirstTrend,
  armPhase,
  armVisitor,
  giveTreasure,
  pinDice,
  placePlayer,
  setCash,
  setJinnangPiles,
  setTreasureDeck,
} from "@dafung/core/engine/planter";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { grantIncomeCity } from "../city-route";
import { prepareContestDuel } from "../contest-duel";
import { takeTreasures } from "../treasure-deck";
import { openHeadlessTestRoom } from "./headless-player-room";
import { eventFrame, isReceipt } from "./seat-frames";

it("仅剩银两时自动发奖，末席归座重发原操作只到账一次并在同轮达标", async () => {
  const room = await openHeadlessTestRoom([], (g) => {
    const last = prepareContestDuel(g);
    setCash(g, 2, 14000);
    setJinnangPiles(g, ["冲车", "急行令"], Array(4).fill("布防"));
    setTreasureDeck(g, []);
    pinDice(g, "duel", [1, 2, 6]);
    return last;
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  try {
    const wires = await Promise.all(players.map(room.connect));
    const last = players[room.scenario!];
    const lost = room.dropNextReceipt();
    expect(last.act({ type: "chooseLand", command: "endDecision" }).status).toBe("submitted");
    const accepted = await lost;
    expect(accepted.outcome).toBe("accepted");
    await Promise.all(wires.map((wire) => wire.waitClosed(2000)));
    room.restart();
    await Promise.all(players.map(room.connect));
    expect(await last.readUntil(isReceipt, "重发末席落格")).toEqual(accepted);
    for (const player of players) {
      const { snapshot } = player.view;
      expect(player.view.contestPrize).toBeNull();
      expect(snapshot.contestPrize).toEqual({ kind: "cash", seat: 2, cash: 1000 });
      expect(snapshot.players[2].cash).toBe(15000);
      expect(snapshot.winner).toBe(snapshot.players[2].id);
      expect(snapshot.round).toBe(9);
    }
  } finally {
    await room.close();
  }
});

it("富甲天下结清挂债和守城收益后只让榜首领奖，奖金使其反超同轮达标者", async () => {
  const room = await openHeadlessTestRoom([], (g) => {
    // 固定种子下 0 席为末席。1 席守县城，2 席守郡城。
    armPhase(g, { activeIndex: 0, round: 7, turnNumber: 21, turnPhase: "AwaitingDecision" });
    armFirstTrend(g, "富甲天下");
    // 1 席实收破产席的 70 两和两轮守城的 150 两，达标时净增比 2 席少 10 两。
    setCash(g, 0, 70);
    setCash(g, 1, 14800);
    setCash(g, 2, 14700);
    g.submitCommand({ type: "endDecision" });
    const city = grantIncomeCity(g, 1, "县");
    grantIncomeCity(g, 2, "郡");
    for (let i = 0; i < 5; i++) {
      armPhase(g, { turnPhase: "AwaitingDecision" });
      g.submitCommand({ type: "endDecision" });
    }
    const [seal] = takeTreasures(g, "传国玉玺");
    giveTreasure(g, 1, [seal]);
    placePlayer(g, 0, city.index);
    armVisitor(g, city.propertyId, 1);
    armPhase(g, { turnPhase: "AwaitingTreasureOwner" });
    return seal.id;
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const [buyer, seller, winner] = players;
  const sealId = room.scenario!;
  try {
    const wires = await Promise.all(players.map(room.connect));
    seller.act({ type: "chooseTreasureMode", mode: "premium" });
    seller.act({ type: "selectTreasure", treasureId: sealId });
    const lost = room.dropNextReceipt();
    expect(seller.act({ type: "confirm" }).status).toBe("submitted");
    const accepted = await lost;
    expect(accepted.outcome).toBe("accepted");
    await Promise.all(wires.map((wire) => wire.waitClosed(2000)));
    room.restart();
    await Promise.all(players.map(room.connect));
    expect(await seller.readUntil(isReceipt, "坐地起价重发")).toEqual(accepted);
    for (const player of players) {
      const { snapshot } = player.view;
      expect(snapshot.pendingDebt).toMatchObject({
        amount: 1300,
        creditor: snapshot.players[1].id,
        reservedTreasureId: sealId,
      });
      expect(snapshot.players.map((p) => p.cash)).toEqual([70, 14875, 14815]);
      expect(snapshot.trendContest).toMatchObject({ phase: "active", scores: [0, 75, 115] });
    }

    expect(buyer.act({ type: "declareBankruptcy" }).status).toBe("submitted");
    expect((await buyer.readUntil(isReceipt, "认破产")).outcome).toBe("accepted");
    await room.advance(1);
    for (const player of players) {
      const { events } = await player.readUntil(
        eventFrame("trendContestChanged"),
        "清算、守城收益和锁榜",
      );
      expect(events.filter((e) => e.kind === "trendContestChanged")).toMatchObject([
        { contest: { phase: "active", scores: [-70, 145, 115] } },
        { contest: { phase: "active", scores: [-70, 220, 115] } },
        { contest: { phase: "active", scores: [-70, 220, 230] } },
        { contest: { phase: "finished", bankruptSeats: [0], winnerSeat: 2 } },
      ]);
      expect(player.view.snapshot).toMatchObject({
        turnPhase: "AwaitingContestPrize",
        decisionOwner: 2,
        round: 9,
        winner: null,
        pendingDebt: null,
        trendContest: { phase: "finished", winnerSeat: 2 },
      });
      expect(player.view.snapshot.players.map((p) => p.cash)).toEqual([0, 15020, 14930]);
      if (player !== winner) expect(player.view.contestPrize).toBeNull();
    }
    expect(winner.view.contestPrize!.candidates[0]).toEqual({
      kind: "cash",
      cash: 1000,
      unavailableReason: null,
    });
    expect(winner.act({ type: "selectContestPrize", index: 0 }).status).toBe("draft");
    expect(winner.act({ type: "confirm" }).status).toBe("submitted");
    const prize = { kind: "cash", seat: 2, cash: 1000 } as const;
    for (const player of players) {
      const { events } = await player.readUntil(eventFrame("gameOver"), "领奖后判胜");
      expect(events.filter((e) => e.kind === "cashChanged" || e.kind === "gameOver")).toMatchObject(
        [
          { kind: "cashChanged", reason: "contest-prize", seat: 2, delta: 1000, cashAfter: 15930 },
          { kind: "gameOver", seat: 2, round: 9 },
        ],
      );
      expect(player.view.snapshot.players.map((p) => p.cash)).toEqual([0, 15020, 15930]);
      expect(player.view.snapshot.contestPrize).toEqual(prize);
    }
    room.restart();
    await Promise.all(players.map(room.connect));
    for (const player of players) {
      const { snapshot } = player.view;
      expect(snapshot.pendingDebt).toBeNull();
      expect(snapshot.players.map((p) => p.cash)).toEqual([0, 15020, 15930]);
      expect(snapshot.contestPrize).toEqual(prize);
      expect(snapshot.trendContest).toMatchObject({
        phase: "finished",
        scores: [-70, 220, 230],
        bankruptSeats: [0],
        leadingSeats: [2],
        winnerSeat: 2,
      });
      expect(snapshot.winner).toBe(snapshot.players[2].id);
    }
  } finally {
    await room.close();
  }
});
