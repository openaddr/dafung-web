import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armDebt,
  armFirstTrend,
  armPhase,
  giveJinnang,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { openHeadlessTestRoom, openMemoryTestRoom } from "./headless-player-room";
import { selectCardForTarget } from "./jinnang-target-step";
import { loseAcceptedReceipt } from "./receipt-loss";
import { eventFrame, isReceipt } from "./seat-frames";

function prepareAttacks(g: GameEngine) {
  armPhase(g, { round: 8, turnNumber: 24, activeIndex: 1, turnPhase: "AwaitingJinnang" });
  armFirstTrend(g, "文和乱武");
  const tile = g.activePlayer.capitalIndex;
  giveJinnang(g, 0, ["挟天子以令诸侯", "急行令"]);
  giveJinnang(g, 1, ["布防", "识破诡计"]);
  giveJinnang(g, 2, []);
  setJinnangPiles(g, ["火烧连营", "投石", "投石", "投石"], []);
  const shield = { type: "useJinnang", cardId: "布防" } as const;
  expect(g.submitCommand(shield)).toBeUndefined();
  expect(g.submitCommand({ ...shield, targets: [tile] })).toBeUndefined();
  armPhase(g, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(g, 0, g.activePlayer.capitalIndex - 1);
  expect(g.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  expect(g.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  expect(g.activeIndex).toBe(0);
  expect(g.round).toBe(8);
  return tile;
}

it.each(["单机", "联机"])(
  "%s额外回合首张投石被识破，第二张只扣盾，补牌后重发不重复领奖也不重置进攻上限",
  async (mode) => {
    const room =
      mode === "单机"
        ? await openMemoryTestRoom(prepareAttacks)
        : await openHeadlessTestRoom([], prepareAttacks);
    const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
    const [actor, owner] = players;
    const tile = room.scenario!;
    const selectNextStone = async () => {
      await selectCardForTarget(actor, 1);
      expect(actor.view.jinnang?.targets?.selected).toEqual([tile]);
    };
    try {
      await Promise.all(players.map(room.connect));
      await selectCardForTarget(actor, 1);
      expect(actor.act({ type: "toggleTarget", id: tile }).status).toBe("draft");
      expect(actor.act({ type: "confirm" }).status).toBe("submitted");
      expect((await actor.readUntil(isReceipt, "首次投石")).outcome).toBe("accepted");
      await owner.readUntil(eventFrame("reactionOpened"), "等待识破");
      if ("restart" in room) room.restart();
      const wires = await Promise.all(players.map(room.connect));
      expect(owner.view.reaction?.selectedCard?.cardId).toBe("识破诡计");
      expect(owner.act({ type: "confirm" }).status).toBe("submitted");
      for (const p of players) {
        await p.readUntil(eventFrame("jinnangVoided"), "识破投石");
        const { snapshot } = p.view;
        expect(snapshot.trend!.pursuitTarget).toBeNull();
        expect(snapshot.players[1].properties[0].shield![0].points).toBe(6);
        expect(snapshot.players[0].jinnangHandCount).toBe(2);
      }
      await selectNextStone();
      const accepted = await loseAcceptedReceipt(room, wires, () => actor.act({ type: "confirm" }));
      if ("restart" in room) room.restart();
      const resumed = await Promise.all(players.map(room.connect));
      expect(await actor.readUntil(isReceipt, "重发投石")).toEqual(accepted);
      for (const p of players) {
        const { snapshot } = p.view;
        expect(snapshot.trend!.pursuitTarget).toBe(0);
        expect(snapshot.attackJinnangPlayed).toBe(2);
        expect(snapshot.players[1].properties[0]).toMatchObject({
          defense: 40,
          shield: [{ points: 3 }],
        });
        expect(snapshot.players[0].jinnangHandCount).toBe(3);
        expect(snapshot.players[0].jinnangHand).toEqual(
          p === actor ? ["急行令", "投石", "火烧连营"] : [],
        );
        expect(snapshot.log.filter(({ brief }) => brief.includes("因「文和乱武」"))).toMatchObject([
          { brief: expect.stringContaining("2 张锦囊") },
        ]);
        if (p !== actor) expect(JSON.stringify(resumed[p.seat].frames)).not.toContain("火烧连营");
      }
      await selectNextStone();
      actor.act({ type: "toggleTarget", id: tile });
      await room.connect(actor);
      expect(actor.view.jinnang?.targets?.selected).toEqual([]);
      expect(actor.act({ type: "confirm" }).status).toBe("unavailable");
      actor.act({ type: "toggleTarget", id: tile });
      expect(actor.act({ type: "confirm" }).status).toBe("submitted");
      await actor.readUntil(eventFrame("propertyDamaged"), "立即打出奖励牌");
      expect(actor.view.jinnang!.options).toMatchObject([
        { id: "急行令", available: true },
        { id: "火烧连营", available: false },
      ]);
    } finally {
      await room.close();
    }
  },
);

it.each([0, 2])("追击目标为 %i 席，0 席破产前后重建房间，仅目标出局才重开首攻", async (target) => {
  const room = await openHeadlessTestRoom([], (g) => {
    armPhase(g, { round: 8, turnNumber: 24, activeIndex: target });
    armFirstTrend(g, "文和乱武");
    giveJinnang(g, 0, []);
    giveJinnang(g, target, ["投石"]);
    setJinnangPiles(g, ["净化", "临阵磨枪", "布防", "投石", "增援", "急行令"], []);
    const cmd = { type: "useJinnang", cardId: "投石" } as const;
    expect(g.submitCommand(cmd)).toBeUndefined();
    expect(g.submitCommand({ ...cmd, targets: [g.players[1].capitalIndex] })).toBeUndefined();
    armPhase(g, { activeIndex: 0 });
    armDebt(g, 20000, null);
    return g.players[2].capitalIndex;
  });
  const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const [debtor, next] = players;
  try {
    await Promise.all(players.map(room.connect));
    const restart = async () => {
      room.restart();
      await Promise.all(players.map(room.connect));
    };
    await restart();
    for (const p of players) {
      expect(p.view.snapshot.trend!.pursuitTarget).toBe(target);
      expect(p.view.snapshot.pendingDebt).toMatchObject({ amount: 20000 });
    }
    expect(debtor.act({ type: "declareBankruptcy" }).status).toBe("submitted");
    expect((await debtor.readUntil(isReceipt, "认破产")).outcome).toBe("accepted");
    for (const p of players) await p.readUntil(eventFrame("playerBankrupt"), "破产与换轮");
    function checkTarget() {
      for (const p of players) {
        expect(p.view.snapshot).toMatchObject({
          round: 9,
          activeIndex: 1,
          pendingDebt: null,
          trend: { pursuitTarget: target === 0 ? null : 2 },
        });
        expect(p.view.snapshot.players[0].isBankrupt).toBe(true);
        expect(p.view.decisionPoint !== null).toBe(p === next);
      }
    }
    checkTarget();
    await restart();
    checkTarget();
    await selectCardForTarget(next, 0);
    expect(next.act({ type: "toggleTarget", id: room.scenario! }).status).toBe("draft");
    expect(next.act({ type: "confirm" }).status).toBe("submitted");
    await next.readUntil(eventFrame("propertyDamaged"), "破产后继续进攻");
    expect(next.view.snapshot.trend!.pursuitTarget).toBe(1);
    expect(next.view.snapshot.players[1].jinnangHand).toEqual(["布防", "临阵磨枪", "净化"]);
  } finally {
    await room.close();
  }
});
