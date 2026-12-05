import { answerRoundSkillDraft } from "./round-skill-answers";
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { heldSkillOf } from "@dafung/core/engine/held-skills";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";
/** 锦囊门垫(#122/T2):回合开始可能停在锦囊卷轴相位,直调 rollAndMove 的测试先「今不用」。
 *  pass 不掷骰,骰流与断言不受扰。 */
function passJinnang<T extends { turnPhase: string; resolveJinnang(cardId: string | null): void }>(
  e: T,
): T {
  while (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
  return e;
}

const MAP = loadMap(guanzhongData);

function makeEngine(seed = 1): GameEngine {
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

/** 驱动选都到完成(人类选第一个空城,bot 自动)。 */
function finishSetup(e: GameEngine) {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 50) {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) break;
    if (e.players[idx].isBot) e.aiSetupStep();
    else {
      const capIdx = e.firstAvailableCapitalIndex();
      if (capIdx < 0) break;
      e.pickCapital(idx, capIdx);
    }
  }
}

/** 驱动当前玩家完成回合(默认抉择),直到进入下一玩家 Roll 或 GameOver。 */
function autoResolve(e: GameEngine) {
  let guard = 0;
  while (e.turnPhase !== "Roll" && e.turnPhase !== "GameOver" && guard++ < 20) {
    if (e.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(e);
    else if (e.turnPhase === "AwaitingDecision") e.endDecision();
    else if (e.turnPhase === "AwaitingTreasureOwner") e.resolveTreasureOwner({ type: "skip" });
    else if (e.turnPhase === "AwaitingBankruptcySettle") e.declareBankruptcy();
    else break;
  }
}

/** 打满一整轮(每位玩家各行动一次)。 */
function playFullRound(e: GameEngine) {
  for (let i = 0; i < e.players.length && !e.isOver; i++) {
    passJinnang(e).rollAndMove();
    autoResolve(e);
  }
}

const SKILL_ID = "qingnang"; // 技 id 去将名前缀(ADR-0036:技名拼音)

/** 某技能的击发次数(按战报 skill 行统计)。 */
const fireCount = (e: GameEngine, skillId: string) =>
  e.log.filter((l) => l.category === "skill" && l.detail.includes(`skill=${skillId} `)).length;

describe("青囊", () => {
  it("持有者定位:RoundStart 主体=锚点(subject≠owner)时回的是持有者的血,主体不动", () => {
    const e = makeEngine(1);
    finishSetup(e);
    e.gainSkill(0, SKILL_ID);
    e.addStamina(0, -40); // 100 → 60
    const s1 = e.players[1].stamina;
    e.dispatchMoment("RoundStart", { subject: 1 }); // 主体=座位 1(锚点),持有者=座位 0
    expect(e.players[0].stamina).toBe(75); // 持有者 +15
    expect(e.players[1].stamina).toBe(s1); // 主体分文未动
    expect(heldSkillOf(e.players[0], SKILL_ID).lastFiredRound).toBe(e.round); // 生效记冷却
  });

  it("真实轮次驱动 cooldown 3 轮:round 2 回、3/4 不回、5 再回", () => {
    const e = makeEngine(1);
    finishSetup(e);
    e.gainSkill(0, SKILL_ID);
    e.addStamina(0, -40); // 60
    playFullRound(e); // round 1→2:轮首 RoundStart 首次触发
    expect(e.round).toBe(2);
    expect(e.players[0].stamina).toBe(75);
    expect(heldSkillOf(e.players[0], SKILL_ID).lastFiredRound).toBe(2);
    playFullRound(e); // 2→3:3-2=1 < 3 冷却内不触发
    expect(e.players[0].stamina).toBe(75);
    playFullRound(e); // 3→4:4-2=2 < 3 仍冷却
    expect(e.round).toBe(4);
    expect(e.players[0].stamina).toBe(75);
    playFullRound(e); // 4→5:5-2=3 ≥ 3 再触发
    expect(e.round).toBe(5);
    expect(e.players[0].stamina).toBe(90);
    expect(heldSkillOf(e.players[0], SKILL_ID).lastFiredRound).toBe(5);
    expect(fireCount(e, SKILL_ID)).toBeGreaterThanOrEqual(2); // 战报行至少两条(其他席位习得青囊时合并计数)
  });

  it("clamp:满 100 回血溢出作废(体力仍 100,技能已击发照记战报/冷却)", () => {
    const e = makeEngine(1);
    finishSetup(e);
    e.gainSkill(0, SKILL_ID);
    expect(e.players[0].stamina).toBe(100);
    e.dispatchMoment("RoundStart", { subject: 1 });
    expect(e.players[0].stamina).toBe(100); // +15 溢出作废
    expect(heldSkillOf(e.players[0], SKILL_ID).lastFiredRound).toBe(e.round); // 击发事实不因 clamp 吞掉
    expect(fireCount(e, SKILL_ID)).toBe(1);
    // 事件语义=宣告实际差(#568 病 A):满体力击发仍产 staminaChanged(delta=0),
    // 「+0 不演出」由表现层折算处单点守卫(event-extract),发射点不各贴守卫
    expect(e.snapshot().events.find((x) => x.kind === "staminaChanged")).toMatchObject({
      kind: "staminaChanged",
      seat: 0,
      delta: 0,
      reason: "skill",
    });
  });

  it("回血只加不减,不触发耗竭", () => {
    const e = makeEngine(1);
    finishSetup(e);
    e.gainSkill(0, SKILL_ID);
    e.addStamina(0, -85); // 从低体力恢复。
    e.dispatchMoment("RoundStart", { subject: 1 });
    expect(e.players[0].stamina).toBe(30);
    expect(e.players[0].resting).toBe(false);
    expect(e.players[0].skipTurns).toBe(0); // 无跳回合惩罚
  });
});
