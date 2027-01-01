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
import { answerRoundSkillDraft } from "../round-skill-answers";
import { openHeadlessTestRoom } from "./headless-player-room";
import { loseAcceptedReceipt } from "./receipt-loss";
import { eventFrame, isReceipt } from "./seat-frames";

it("联机从间隔、预告到生效逐席恢复，抽尽洗回时重发只补给一次并隐藏下一场", async () => {
  const rewards = [
    ["兵粮寸断", "冲车", "投石"],
    ["布防", "急行令", "净化"],
    ["临阵磨枪", "修缮", "增援"],
  ];
  const room = await openHeadlessTestRoom([], (g) => {
    g.dice.setRngState(4_151_932_303); // 跳轮期间避开细水长流触发领奖，第 78 轮休养生息。
    const last = (g.roundAnchor + 2) % 3;
    function endRound(round: number) {
      armPhase(g, {
        round,
        turnNumber: round * 3,
        activeIndex: last,
        turnPhase: "AwaitingDecision",
      });
      expect(g.submitCommand({ type: "endDecision" })).toBeUndefined();
      if (g.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(g);
    }
    armPhase(g, { round: 9 });
    armFirstTrend(g, "兵荒马乱");
    endRound(9);
    // 把休养生息留在第十三场，其余场次只推进生效与收尾。
    for (let scene = 2; scene < 13; scene++) {
      const { name, startRound, remaining } = g.trend!;
      if (name === "休养生息") armNextTrend(g, remaining[0], startRound);
      endRound(startRound - 1);
      endRound(g.trend!.endRound);
    }
    expect(g.trend).toMatchObject({ name: "休养生息", remaining: [] });
    const { startRound } = g.trend!;
    // 预告轮各自回都，生效轮依次抵达无主城。常规摸牌只有识破，轮末才有补给。
    for (const [seat, p] of g.players.entries()) {
      giveJinnang(g, seat, []);
      placePlayer(g, seat, p.capitalIndex - 1);
    }
    setJinnangPiles(g, [...rewards.flat().reverse(), ...Array(12).fill("识破诡计")], []);
    const round = startRound - 2;
    armPhase(g, { round, turnNumber: round * 3, activeIndex: last, turnPhase: "AwaitingDecision" });
    armLanding(g, {
      kind: "PropertyAvailable",
      propertyId: g.board.at(g.activePlayer.position).propertyId,
    });
    return startRound;
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const startRound = room.scenario!;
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
      for (const [seat, wire] of wires.entries()) {
        const frames = JSON.stringify(wire.frames);
        expect(frames).not.toMatch(/"rngState"|"remaining"|"scheduled"/);
        if (players[seat].view.snapshot.round < startRound - 1)
          expect(frames).not.toContain("休养生息");
      }
    };
    const recover = async () => {
      checkPrivacy();
      const before = states();
      room.restart();
      wires = await Promise.all(players.map(room.connect));
      expect(states()).toEqual(before);
    };
    await recover();
    checkPrivacy();

    const end = (p: HeadlessPlayer) => p.act({ type: "chooseLand", command: "endDecision" });
    const last = players[players[0].view.snapshot.activeIndex];
    expect(end(last)).toEqual({ status: "submitted" });
    const trend = { name: "休养生息", startRound, endRound: startRound } as const;
    for (const p of players) {
      await p.readUntil(eventFrame("roundStarted"), "预告本批最后一场");
      expect(p.view.snapshot.trend).toEqual({ ...trend, phase: "announced" });
    }
    await recover();
    await room.advance(AUTO_ROLL_DELAY_MS * 3 + 1);
    for (const p of players) {
      await p.readUntil(eventFrame("roundStarted"), "开始休养");
      expect(p.view.snapshot.trend).toEqual({ ...trend, phase: "active", restAttackers: [] });
    }
    await recover();
    for (let turn = 0; turn < players.length; turn++) {
      await room.advance(AUTO_ROLL_DELAY_MS + 1);
      for (const p of players) await p.readUntil(eventFrame("landingResolved"), "生效轮落格");
      const actor = players[last.view.snapshot.activeIndex];
      if (actor === last) break;
      expect(end(actor)).toEqual({ status: "submitted" });
      expect((await actor.readUntil(isReceipt, "放弃购城")).outcome).toBe("accepted");
    }
    const receipt = await loseAcceptedReceipt(room, wires, () => end(last));
    checkPrivacy();
    room.restart();
    wires = await Promise.all(players.map(room.connect));
    expect(await last.readUntil(isReceipt, "重发轮末放弃购城")).toEqual(receipt);
    checkPrivacy();
    for (const p of players) {
      expect(p.view.snapshot).toMatchObject({
        round: startRound + 1,
        trend: null,
        jinnangDeckCount: 0,
      });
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
