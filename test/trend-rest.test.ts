import { expect, it } from "bun:test";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  setCash,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { makeEngine } from "./guanzhong-opening";

it.each([
  [12, 3, 0],
  [7, 1, 3],
  [3, 0, 3],
])(
  "四席休养，含弃牌共 %i 张，各得 %i 张余 %i 张，守城收益达标仍结清补给和技能再判胜",
  (total, count, left) => {
    const bonus: TriggerSkill = {
      id: "rest-draw-bonus",
      name: "得牌测试技",
      desc: "每次得牌后得银 2 两",
      when: "JinnangGained",
      stage: "after",
      effect: "gainCash",
      params: { amount: 2 },
    };
    SKILLS.push(bonus);
    try {
      const g = makeEngine(
        7,
        ["魏", "蜀", "吴", "汉"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
      );
      armPhase(g, { phase: "Playing", turnPhase: "AwaitingDecision", activeIndex: 3, round: 8 });
      armFirstTrend(g, "休养生息");
      grantProperty(g, 0, "prop-wujun", 1);
      setCash(g, 0, g.targetNetWorth - 115);
      setCash(g, 3, g.targetNetWorth - 1);
      setJinnangPiles(g, ["急行令"], Array(total - 1).fill("布防"));
      g.gainSkill(3, bonus.id);

      expect(g.submitCommand({ type: "endDecision" })).toBeUndefined();

      expect(g.players.map((p) => p.jinnangHand.length)).toEqual([count, count, count, count]);
      expect(g.jinnangDeck.length + g.jinnangDiscard.length).toBe(left);
      expect(g.winner).toBe(g.players[count === 0 ? 0 : 3]);
      expect(g.players[3].cash).toBe(g.targetNetWorth + (count === 0 ? -1 : 1));
      const rest = readWarReport(g.snapshot().log).filter(({ brief }) =>
        brief.includes("休养生息"),
      );
      expect(rest).toHaveLength(count === 0 ? 1 : 4);
      expect(g.matchStatistics.finished!.seats.map((s) => s.cards.drawn)).toEqual([0, 0, 0, 0]);
    } finally {
      SKILLS.splice(SKILLS.indexOf(bonus), 1);
    }
  },
);

it("投石被识破，额外回合仍无补给。守方只识破、取消投石和过河拆桥，照领一次", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", turnPhase: "AwaitingJinnang", round: 8 });
  armFirstTrend(g, "休养生息");
  grantProperty(g, 0, g.board.at(0).propertyId, 1);
  grantProperty(g, 1, g.board.at(1).propertyId, 1);
  giveJinnang(g, 0, ["投石", "挟天子以令诸侯"]);
  giveJinnang(g, 1, ["识破诡计", "投石", "过河拆桥"]);
  setJinnangPiles(g, Array(10).fill("急行令"), []);
  const stone = { type: "useJinnang", cardId: "投石" } as const;
  expect(g.submitCommand(stone)).toBeUndefined();
  expect(g.submitCommand({ ...stone, targets: [1] })).toBeUndefined();
  expect(
    g.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" }),
  ).toBeUndefined();
  expect(g.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
  expect(g.activeIndex).toBe(0);
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
  expect(g.activeIndex).toBe(1);
  expect(g.submitCommand(stone)).toBeUndefined();
  expect(g.submitCommand({ ...stone, cancel: true })).toBeUndefined();
  const dismantle = { type: "useJinnang", cardId: "过河拆桥" } as const;
  expect(g.submitCommand(dismantle)).toBeUndefined();
  expect(g.submitCommand({ ...dismantle, targets: [0] })).toBeUndefined();
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });

  expect(
    g.gameEvents.filter((e) => e.kind === "jinnangDrawn" && e.origin === "trend-rest"),
  ).toMatchObject([{ seat: 1, count: 3 }]);
});

it("预告轮的进攻和活动轮的旧燃烧不影响补给，额外回合首次发动火攻失去资格", () => {
  const g = makeEngine();
  armPhase(g, {
    phase: "Playing",
    turnPhase: "AwaitingJinnang",
    activeIndex: 1,
    round: 7,
    turnNumber: 14,
  });
  armFirstTrend(g, "休养生息");
  grantProperty(g, 0, g.board.at(0).propertyId, 1);
  grantProperty(g, 1, g.board.at(3).propertyId, 1);
  giveJinnang(g, 1, ["火烧连营"]);
  giveJinnang(g, 0, ["挟天子以令诸侯"]);
  g.gainSkill(0, "huogong");
  setJinnangPiles(g, Array(15).fill("布防"), []);
  function finishTurn() {
    armPhase(g, { turnPhase: "AwaitingDecision" });
    expect(g.submitCommand({ type: "endDecision" })).toBeUndefined();
  }
  const wall = { type: "useJinnang", cardId: "火烧连营" } as const;
  g.submitCommand(wall);
  g.submitCommand({ ...wall, targets: [0] });
  finishTurn();
  expect(g.trend).toMatchObject({ name: "休养生息", phase: "active", startRound: 8, endRound: 8 });
  expect(g.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  finishTurn();
  expect(g.activeIndex).toBe(0);
  const fire = { type: "useSkill", skillId: "huogong" } as const;
  expect(g.submitCommand(fire)).toBeUndefined();
  expect(g.submitCommand({ ...fire, targets: [3] })).toBeUndefined();
  finishTurn();
  finishTurn();

  expect(
    g.gameEvents.filter(
      (e) =>
        e.kind === "propertyDamaged" || (e.kind === "jinnangDrawn" && e.origin === "trend-rest"),
    ),
  ).toMatchObject([
    { origin: "burning", sourceSeat: 1, defenseLoss: 1 },
    { origin: "trend-rest", seat: 1, count: 3 },
  ]);
});

it("兵粮寸断和横征暴敛都不影响休养，恢复后双方照领轮末补给", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", turnPhase: "AwaitingJinnang", round: 8 });
  armFirstTrend(g, "休养生息");
  setJinnangPiles(g, Array(10).fill("布防"), []);
  giveJinnang(g, 0, ["兵粮寸断"]);
  giveJinnang(g, 1, ["横征暴敛"]);
  const skip = { type: "useJinnang", cardId: "兵粮寸断" } as const;
  expect(g.submitCommand(skip)).toBeUndefined();
  expect(g.submitCommand({ ...skip, targets: [1] })).toBeUndefined();
  armPhase(g, { turnPhase: "AwaitingDecision" });
  g.submitCommand({ type: "endDecision" });
  expect(g.activePlayer.jinnangHand).toEqual(["横征暴敛"]);
  expect(g.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();

  const snapshot = g.snapshot();
  const restored = makeEngine();
  restored.restoreFromSnapshot(JSON.parse(JSON.stringify(snapshot)));
  armPhase(restored, { turnPhase: "AwaitingDecision" });
  restored.submitCommand({ type: "endDecision" });
  expect(restored.gameEvents.filter((e) => e.kind === "jinnangDrawn")).toMatchObject([
    { round: 8, seat: 0, origin: "trend-rest", count: 3 },
    { round: 8, seat: 1, origin: "trend-rest", count: 3 },
    { round: 9, seat: 0, count: 2 },
  ]);
  expect(() =>
    makeEngine().restoreFromSnapshot({
      ...snapshot,
      trend: { ...snapshot.trend!, restAttackers: undefined },
    }),
  ).toThrow(/休养生息/);
});
