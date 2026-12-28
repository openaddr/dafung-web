import { expect, it } from "bun:test";
import {
  armFirstTrend,
  armLanding,
  armNextTrend,
  armPhase,
  giveJinnang,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { openHeadlessTestRoom } from "./headless-player-room";
import { eventFrame, isReceipt } from "./seat-frames";

it("联机从间隔、预告到生效逐席恢复，收尾重发只补给一次并隐藏下一场", async () => {
  const rewards = [
    ["兵粮寸断", "冲车", "投石"],
    ["布防", "急行令", "净化"],
    ["临阵磨枪", "修缮", "增援"],
  ];
  const room = await openHeadlessTestRoom([], (g) => {
    const last = (g.roundAnchor + 2) % 3;
    armPhase(g, { round: 9, turnNumber: 27, activeIndex: last, turnPhase: "AwaitingDecision" });
    armFirstTrend(g, "兵荒马乱");
    g.submitCommand({ type: "endDecision" });
    armNextTrend(g, "休养生息", 13);
    // 预告轮各自回都，生效轮依次抵达无主城。常规摸牌只有识破，轮末才有补给。
    for (const [seat, p] of g.players.entries()) {
      giveJinnang(g, seat, []);
      placePlayer(g, seat, p.capitalIndex - 1);
    }
    setJinnangPiles(g, [...rewards.flat().reverse(), ...Array(12).fill("识破诡计")], []);
    armPhase(g, { round: 11, turnNumber: 33, activeIndex: last, turnPhase: "AwaitingDecision" });
    armLanding(g, {
      kind: "PropertyAvailable",
      propertyId: g.board.at(g.activePlayer.position).propertyId,
    });
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  try {
    let wires = await Promise.all(players.map(room.connect));
    const states = () =>
      players.map(({ view }) => {
        const { round, turnNumber, turnPhase, activeIndex, players, trend, jinnangDeckCount } =
          view.snapshot;
        return {
          round,
          turnNumber,
          turnPhase,
          activeIndex,
          players,
          trend,
          jinnangDeckCount,
          point: view.decisionPoint,
          options: view.decisionOptions,
        };
      });
    const checkPrivacy = () => {
      for (const wire of wires)
        expect(JSON.stringify(wire.frames)).not.toMatch(
          /"rngState"|"remaining"|"scheduled"|开疆拓土/,
        );
    };
    const recover = async () => {
      checkPrivacy();
      const before = states();
      room.restart();
      wires = await Promise.all(players.map(room.connect));
      expect(states()).toEqual(before);
    };
    await recover();
    for (const wire of wires) expect(JSON.stringify(wire.frames)).not.toContain("休养生息");

    const end = (p: HeadlessPlayer) =>
      expect(p.act({ type: "chooseLand", command: "endDecision" }).status).toBe("submitted");
    const last = players[players[0].view.snapshot.activeIndex];
    end(last);
    const trend = { name: "休养生息", startRound: 13, endRound: 13 } as const;
    for (const p of players) {
      await p.readUntil(eventFrame("roundStarted"), "第 12 轮预告");
      expect(p.view.snapshot.trend).toEqual({ ...trend, phase: "announced" });
    }
    await recover();
    await room.advance(AUTO_ROLL_DELAY_MS * 3 + 1);
    for (const p of players) {
      await p.readUntil(eventFrame("roundStarted"), "第 13 轮开始休养");
      expect(p.view.snapshot.trend).toEqual({ ...trend, phase: "active", restAttackers: [] });
    }
    await recover();
    for (let turn = 0; turn < players.length; turn++) {
      await room.advance(AUTO_ROLL_DELAY_MS + 1);
      for (const p of players) await p.readUntil(eventFrame("landingResolved"), "生效轮落格");
      const actor = players[last.view.snapshot.activeIndex];
      if (actor === last) break;
      end(actor);
      expect((await actor.readUntil(isReceipt, "放弃购城")).outcome).toBe("accepted");
    }
    const lost = room.dropNextReceipt();
    end(last);
    const receipt = await lost;
    expect(receipt.outcome).toBe("accepted");
    await Promise.all(wires.map((wire) => wire.waitClosed(2000)));
    checkPrivacy();
    room.restart();
    wires = await Promise.all(players.map(room.connect));
    expect(await last.readUntil(isReceipt, "重发轮末放弃购城")).toEqual(receipt);
    checkPrivacy();
    for (const p of players) {
      expect(p.view.snapshot).toMatchObject({ round: 14, trend: null, jinnangDeckCount: 0 });
      for (const [seat, other] of p.view.snapshot.players.entries()) {
        expect(other.jinnangHandCount).toBe(7);
        expect(other.jinnangHand).toEqual(
          seat === p.seat ? [...Array(4).fill("识破诡计"), ...rewards[seat]] : [],
        );
      }
    }
  } finally {
    await room.close();
  }
});
