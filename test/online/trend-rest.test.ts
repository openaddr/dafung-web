import { expect, it } from "bun:test";
import { readBroadcastHistory } from "@app/fx/recent-broadcast";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  placePlayer,
  grantProperty,
  setCash,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { broadcastReceipts } from "../broadcast-receipts";
import { eventFrame, isReceipt, openHeadlessTestRoom } from "./headless-player-room";
import { startThreeSeatRoom } from "./room-capitals";

it("单机末席额外回合也只领一次，轮末补给与下轮正常摸牌分开，逐席只见自己的牌面", async () => {
  const registry = new RoomRegistry(new MemoryRoomPersistence());
  const { engine: g, roomId, tokens } = await startThreeSeatRoom(registry);
  const connections = new SeatConnections(registry);
  const players = tokens.map((_, seat) => new HeadlessPlayer(roomId, seat));
  try {
    const last = (g.roundAnchor + 2) % 3;
    armPhase(g, { turnPhase: "AwaitingJinnang", activeIndex: last, round: 8, turnNumber: 24 });
    armFirstTrend(g, "休养生息");
    for (const seat of g.players.keys()) giveJinnang(g, seat, []);
    giveJinnang(g, last, ["挟天子以令诸侯"]);
    setJinnangPiles(g, ["临阵磨枪", "增援", "冲车", "投石", "布防", "急行令"], []);
    // 末席先回都接续额外回合，前方六城均无主。
    placePlayer(g, last, g.activePlayer.capitalIndex - 1);
    g.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" });
    g.submitCommand({ type: "rollAndMove" });
    g.submitCommand({ type: "useJinnang", cardId: null });
    g.submitCommand({ type: "rollAndMove" });
    expect(g).toMatchObject({ turnPhase: "AwaitingDecision", turnNumber: 25, round: 8 });

    for (const p of players) {
      const { host, client } = createMemorySocketPair(p.seat);
      const wire = OnlineClient.attach(`ws://localhost/?room=${roomId}&seat=${p.seat}`, client);
      connections.connect(roomId, p.seat, tokens[p.seat], host);
      await p.connect(wire);
    }
    expect(players[last].act({ type: "chooseLand", command: "endDecision" }).status).toBe(
      "submitted",
    );
    const faces = ["投石", "冲车", "增援"];
    for (const p of players) {
      const frame = await p.readUntil(eventFrame("roundStarted"), "休养后开轮");
      const draws = frame.events.filter((e) => e.kind === "jinnangDrawn");
      expect(draws).toMatchObject([
        { round: 8, origin: "trend-rest", seat: 0, count: 1 },
        { round: 8, origin: "trend-rest", seat: 1, count: 1 },
        { round: 8, origin: "trend-rest", seat: 2, count: 1 },
        { round: 9, seat: 0, count: 2 },
      ]);
      for (const draw of draws) {
        if (draw.seat !== p.seat) expect(draw).not.toHaveProperty("cardIds");
        else if (draw.origin === "trend-rest") expect(draw.cardIds).toEqual([faces[p.seat]]);
      }
      const { snapshot } = p.view;
      expect(snapshot.players.map((s) => s.jinnangHandCount)).toEqual([3, 1, 3]);
      expect(snapshot.players[p.seat].jinnangHand).toEqual(g.players[p.seat].jinnangHand);
      expect(snapshot.trend).toBeNull();
      const { groups } = readBroadcastHistory(snapshot, g.board);
      const settlement = broadcastReceipts(groups.filter((group) => group.kind === "roundEnd"));
      expect(
        settlement.filter((r) => r.kind === "notice" && r.title.includes("休养生息")),
      ).toHaveLength(3);
    }
  } finally {
    connections.dismissRoom(roomId, tokens[0]);
  }
});

async function finishOnlineRest(recover: boolean) {
  const room = await openHeadlessTestRoom([], (g) => {
    // 此局蜀为末席，第一次回到柴桑，额外回合必落到无主城。
    expect(g.roundAnchor).toBe(1);
    armPhase(g, { round: 8, turnNumber: 24 });
    armFirstTrend(g, "休养生息");
    placePlayer(g, 0, g.activePlayer.capitalIndex - 1);
    giveJinnang(g, 0, ["横征暴敛", "挟天子以令诸侯"]);
    grantProperty(g, 1, g.board.at(0).propertyId, 1);
    setCash(g, 1, g.targetNetWorth - 1);
    setJinnangPiles(g, ["修缮", "冲车", "净化", "增援", "投石", "布防", "急行令", "临阵磨枪"], []);
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const [shu] = players;
  try {
    let wires = await Promise.all(players.map(room.connect));
    const restart = async () => {
      room.restart();
      wires = await Promise.all(players.map(room.connect));
    };
    const verifyRest = async () => {
      if (recover) await restart();
      for (const p of players)
        expect(p.view.snapshot.trend).toEqual({
          name: "休养生息",
          phase: "active",
          startRound: 8,
          endRound: 8,
          restAttackers: [0],
        });
    };
    const playFirst = async () => {
      expect(shu.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
      expect(shu.act({ type: "confirm" }).status).toBe("submitted");
      expect((await shu.readUntil(isReceipt, "出牌回执")).outcome).toBe("accepted");
    };
    await playFirst();
    for (const p of players) {
      const frame = await p.readUntil(eventFrame("jinnangAnnounced"), "横征暴敛已打出");
      expect(frame.events).toContainEqual(
        expect.objectContaining({
          kind: "trendChanged",
          trend: expect.objectContaining({ restAttackers: [0] }),
        }),
      );
    }
    await verifyRest();
    await playFirst();
    await room.advance(AUTO_ROLL_DELAY_MS + 1);
    for (const p of players) await p.readUntil(eventFrame("turnStarted"), "末席额外回合");
    await verifyRest();
    expect(shu.view.snapshot).toMatchObject({
      activeIndex: 0,
      round: 8,
      turnNumber: 25,
      attackJinnangPlayed: 0,
    });
    expect(shu.act({ type: "pass" }).status).toBe("submitted");
    expect((await shu.readUntil(isReceipt, "不再出牌")).outcome).toBe("accepted");
    await room.advance(AUTO_ROLL_DELAY_MS + 1);
    for (const p of players) await p.readUntil(eventFrame("landingResolved"), "发放前的落格抉择");
    await verifyRest();
    const dropped = recover ? room.dropNextReceipt() : null;
    expect(shu.act({ type: "chooseLand", command: "endDecision" }).status).toBe("submitted");
    if (dropped !== null) {
      const saved = await dropped;
      expect(saved.outcome).toBe("accepted");
      await Promise.all(wires.map((wire) => wire.waitClosed(2000)));
      await restart();
      expect(await shu.readUntil(isReceipt, "重发收尾指令")).toEqual(saved);
    } else {
      for (const p of players) {
        const frame = await p.readUntil(eventFrame("gameOver"), "发放后判胜");
        const draws = frame.events.filter((e) => e.kind === "jinnangDrawn");
        expect(draws).toMatchObject([
          { seat: 1, origin: "trend-rest", count: 3 },
          { seat: 2, origin: "trend-rest", count: 3 },
        ]);
        for (const draw of draws)
          if (draw.seat !== p.seat) expect(draw).not.toHaveProperty("cardIds");
      }
    }
    return players.map((p) => {
      const { snapshot } = p.view;
      expect(snapshot.trend).toBeNull();
      expect(snapshot.winner).toBe(snapshot.players[1].id);
      expect(snapshot.players.map((s) => s.jinnangHandCount)).toEqual([2, 3, 3]);
      for (const [seat, player] of snapshot.players.entries())
        if (seat !== p.seat) expect(player.jinnangHand).toEqual([]);
      return {
        hand: snapshot.players[p.seat].jinnangHand,
        cash: snapshot.players.map((s) => s.cash),
        winner: snapshot.winner,
        reason: snapshot.winReason,
        phase: snapshot.turnPhase,
        remaining: snapshot.jinnangDeckCount,
      };
    });
  } finally {
    await room.close();
  }
}

it("联机出手后、额外回合和补给前后各重启，丢回执重发仍按原资格发牌和判胜", async () => {
  const continuous = await finishOnlineRest(false);
  expect(continuous.map((s) => s.hand)).toEqual([
    ["临阵磨枪", "急行令"],
    ["布防", "投石", "增援"],
    ["净化", "冲车", "修缮"],
  ]);
  expect(await finishOnlineRest(true)).toEqual(continuous);
});
