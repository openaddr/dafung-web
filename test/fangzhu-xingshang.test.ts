// 放逐/行殇引擎结算单测：伤害标记、时机内应答、休整前转账和快照恢复。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { beginGameEventBatch } from "@dafung/core/engine/game-events";
import { setStamina, setCash, setBot, armPhase } from "@dafung/core/engine/planter";
import { heldSkillOf } from "@dafung/core/engine/held-skills";
import { botAct, botSkillChoiceDecision } from "@dafung/core/engine/bot";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { answerRoundSkillDraft } from "./round-skill-answers";
import { loadMap } from "@dafung/core/engine/board-loader";

const MAP = loadMap(guanzhongData);

function makeEngine(seed = 7): GameEngine {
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

function makeEngine3(seed = 7): GameEngine {
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
      { name: "C", isBot: false, guohao: "吴" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

/** 轻量开局:只把相位推到 Playing(同 stamina.test 布景;不断言选都细节)。 */
function finishSetupLite(e: GameEngine) {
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
  e.players.forEach((p) => {
    p.jinnangHand = [];
    p.jinnangHandCount = 0;
  }); // 锦囊相位 inert(#122)
  if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
}

function finishTurn(e: GameEngine) {
  e.endTurn();
  if (e.pendingRoundSkillDraft) answerRoundSkillDraft(e);
}

describe("放逐攒怒(#1377 AC1):损失攒等值标记,增益不攒", () => {
  it("setStamina 损耗经 StaminaLoss 时机攒等值标记;增益方向零攒", () => {
    const e = makeEngine();
    finishSetupLite(e);
    e.gainSkill(0, "fangzhu");
    setStamina(e, 0, 60); // 100→60:损失 40
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(40);
    setStamina(e, 0, 59); // 再损 1:40→41(未达 60,无待决)
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(41);
    expect(e.pendingSkillChoices).toHaveLength(0);
    setStamina(e, 0, 90); // 增益 +31：不攒
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(41);
    setStamina(e, 0, 100); // 回满同样是增益:不攒
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(41);
  });

  it("夹紧后实际损失为准:打空最后一笔记实际差非请求差(请求 −50 实落 −30)", () => {
    const e = makeEngine();
    finishSetupLite(e);
    e.gainSkill(0, "fangzhu");
    setStamina(e, 0, 30); // 100→30:损失 70
    e.respondSkillChoice(0, false);
    setStamina(e, 0, -20); // 请求绝对值 −20(差 −50):夹紧实际 −30(打空最后一笔)
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(100); // 70+30(按实际差)
    expect(e.pendingSkillChoices).toHaveLength(1); // 攒满照常挂问,不影响口径
  });
});

describe("「你可」选择闸(#1377 AC2):达 60 挂待决,发动/放弃", () => {
  it("扣体力当场问放逐，发动后标记归零并继续当前回合", () => {
    const e = makeEngine3();
    finishSetupLite(e);
    armPhase(e, { activeIndex: 0 }); // 布景:座位 0 为活跃(三席局目标取非下家,落账可观察)
    e.gainSkill(0, "fangzhu");
    setStamina(e, 0, 30); // 损失 70 ≥60:挂待决
    expect(e.pendingSkillChoices).toEqual([{ skillId: "fangzhu", ownerSeat: 0, subjectSeat: 0 }]);
    expect(e.turnPhase).toBe("AwaitingSkillChoice");
    expect(e.decisionOwner).toBe(0);
    e.respondSkillChoice(0, true, 2); // 发动:罚座位 2(非下家,+1 落账不被即时消费)
    expect(e.players[2].skipTurns).toBe(1);
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(0); // 归零,超出部分舍弃
    expect(e.turnPhase).toBe("Roll");
    expect(e.activeIndex).toBe(0);
  });

  it("放弃保留标记，下笔损失再次询问", () => {
    const e = makeEngine();
    finishSetupLite(e);
    e.gainSkill(0, "fangzhu");
    setStamina(e, 0, 30); // 70 损失:挂待决
    e.respondSkillChoice(0, false); // 放弃
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(70); // 保留
    expect(e.turnPhase).toBe("Roll");
    expect(e.pendingSkillChoices).toHaveLength(0);
    setStamina(e, 0, 0); // 再损 30 → 100 ≥60:新问
    expect(e.pendingSkillChoices).toHaveLength(1);
    expect(e.turnPhase).toBe("AwaitingSkillChoice");
  });
});

describe("放逐约束(#1377 AC3):不放自己 / 已跳者叠加 / 跨耗竭保留 / 换下后停止累积", () => {
  it("发动不能指定自己:警告拒绝不占待决,窗原地保留", () => {
    const e = makeEngine();
    finishSetupLite(e);
    e.gainSkill(0, "fangzhu");
    setStamina(e, 0, 30);
    e.respondSkillChoice(0, true, 0); // 指自己:拒绝
    expect(e.turnPhase).toBe("AwaitingSkillChoice"); // 窗未走
    expect(e.players[0].skipTurns).toBe(0);
    expect(e.pendingSkillChoices).toHaveLength(1); // 待决未消
    e.respondSkillChoice(0, false); // 放弃收尾
    expect(e.turnPhase).toBe("Roll");
  });

  it("对已在被跳回合中的目标发动:跳过数叠加", () => {
    const e = makeEngine();
    finishSetupLite(e);
    e.gainSkill(0, "fangzhu");
    setStamina(e, 0, 50); // 50 标记,不挂问
    armPhase(e, { activeIndex: 1 });
    expect(e.damageStamina(1, 100, null)).toBe(0);
    expect(e.players[1].skipTurns).toBe(2);
    expect(e.players[1].resting).toBe(true);
    if (e.pendingRoundSkillDraft) answerRoundSkillDraft(e);
    setStamina(e, 0, 10); // 再损 40 → 90，挂待决。
    e.respondSkillChoice(0, true, 1);
    expect(e.players[1].skipTurns).toBe(3);
    finishTurn(e);
    finishTurn(e);
    expect(e.players[1].stamina).toBe(0);
    finishTurn(e);
    expect(e.players[1].skipTurns).toBe(0);
    expect(e.players[1].resting).toBe(false);
    expect(e.players[1].stamina).toBe(100);
  });

  it("耗竭重置体力不清零:标记跨休整周期保留并继续积累", () => {
    const e = makeEngine();
    finishSetupLite(e);
    armPhase(e, { activeIndex: 0 });
    e.gainSkill(0, "fangzhu");
    e.damageStamina(0, 100, null);
    e.respondSkillChoice(0, false); // 放弃:保留
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(100);
    expect(e.players[0].resting).toBe(true);
    finishTurn(e); // 座位 1 回合毕:座位 0 跳 1(2→1),休整中不回满
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(100); // 跳回合不清零
    finishTurn(e); // 再跳 1(1→0):休整期满回满
    expect(e.players[0].resting).toBe(false);
    expect(e.players[0].stamina).toBe(100); // 重置的是体力,不是标记
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(100);
    setStamina(e, 0, 90); // 再损 10:在保留基数上继续积累
    expect(heldSkillOf(e.players[0], "fangzhu").marks).toBe(110);
  });

  it("换下放逐后不再攒标记，另一席的同技仍可应答", () => {
    const e = makeEngine();
    finishSetupLite(e);
    e.gainSkill(0, "fangzhu");
    e.gainSkill(1, "fangzhu");
    setStamina(e, 0, 50);
    setStamina(e, 1, 50);
    e.replaceSkill(0, "fangzhu", "yingzi");
    setStamina(e, 0, 30);
    expect(e.pendingSkillChoices).toHaveLength(0);
    setStamina(e, 1, 30);
    expect(e.decisionOwner).toBe(1);
    expect(heldSkillOf(e.players[1], "fangzhu")).toMatchObject({ marks: 70, lastFiredRound: null });
    e.respondSkillChoice(1, false);
    expect(heldSkillOf(e.players[1], "fangzhu")).toMatchObject({ marks: 70, lastFiredRound: null });
    setStamina(e, 1, 29);
    e.respondSkillChoice(1, true, 0);
    expect(heldSkillOf(e.players[1], "fangzhu")).toMatchObject({
      marks: 0,
      lastFiredRound: e.round,
    });
  });
});

describe("行殇", () => {
  it("在另一诸侯休整前转出 100 两，随后照常休整两次回合", () => {
    const e = makeEngine();
    finishSetupLite(e);
    armPhase(e, { activeIndex: 0 });
    e.gainSkill(0, "xingshang");
    e.gainSkill(1, "xingshang");
    setCash(e, 0, 320); // 都城攻陷实扣 160 两，余银足够支付行殇。
    const beneficiaryBefore = e.players[1].cash;
    beginGameEventBatch(e);

    expect(e.damageStamina(0, 100, null)).toBe(0);

    expect(e.players[0].cash).toBe(60);
    expect(e.players[1].cash).toBe(beneficiaryBefore + 100);
    expect(e.players[0].skipTurns).toBe(2);
    expect(e.pendingSkillChoices).toEqual([]);
    expect(
      e.gameEvents.filter(({ kind }) => kind === "cashChanged" || kind === "exhaustionResolved"),
    ).toMatchObject([
      { kind: "cashChanged", seat: 0, delta: -160, reason: "capital-conquest-loss" },
      { kind: "cashChanged", seat: 0, delta: -100, counterpartSeat: 1 },
      { kind: "cashChanged", seat: 1, delta: 100, counterpartSeat: 0 },
      { kind: "exhaustionResolved", seat: 0, restTurns: 2 },
    ]);
  });

  it("多人持有时按座次转账，先付现有现金，再结算韬光养晦", () => {
    const e = makeEngine3();
    finishSetupLite(e);
    armPhase(e, { activeIndex: 0 });
    e.gainSkill(0, "taoguangyanghui");
    e.gainSkill(1, "xingshang");
    e.gainSkill(2, "xingshang");
    setCash(e, 0, 260); // 都城攻陷后剩 130 两，依座次支付 100 两与 30 两。
    const [, first, second] = e.players.map(({ cash }) => cash);
    beginGameEventBatch(e);

    e.damageStamina(0, 100, null);

    expect(e.players.map(({ cash }) => cash)).toEqual([100, first + 100, second + 30]);
    expect(e.gameEvents.filter(({ kind }) => kind === "skillFired")).toMatchObject([
      { seat: 1, skillId: "xingshang" },
      { seat: 2, skillId: "xingshang" },
      { seat: 0, skillId: "taoguangyanghui" },
    ]);
  });
});

describe("快照序列化(#1377 AC6):标记与待决态往返,空态零扰动", () => {
  it("挂起态+标记经快照往返保真,镜像端可继续应答", () => {
    const e = makeEngine3();
    finishSetupLite(e);
    armPhase(e, { activeIndex: 0 }); // 布景:座位 0 活跃(同 AC2,罚座位 2 落账可观察)
    e.gainSkill(0, "fangzhu");
    setStamina(e, 0, 30); // 70 标记:挂待决
    const mirror = makeEngine3(1); // 种子无关:恢复覆盖 rngState
    mirror.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
    expect(mirror.turnPhase).toBe("AwaitingSkillChoice");
    expect(mirror.pendingSkillChoices).toEqual(e.pendingSkillChoices);
    expect(heldSkillOf(mirror.players[0], "fangzhu").marks).toBe(70);
    mirror.respondSkillChoice(0, true, 2);
    expect(mirror.players[2].skipTurns).toBe(1);
    expect(heldSkillOf(mirror.players[0], "fangzhu").marks).toBe(0);
    expect(mirror.turnPhase).toBe("Roll");
  });

  it("空态不产键:无待决对局的快照无 pendingSkillChoices 键(摘要指纹零扰动口径)", () => {
    const e = makeEngine();
    finishSetupLite(e);
    const json = JSON.stringify(e.snapshot());
    expect(json.includes("pendingSkillChoices")).toBe(false);
    expect(json.includes('"marks"')).toBe(false); // 无标记槽位同样不产键
  });

  it("初始标记随快照恢复，受伤后继续累加", () => {
    const e = makeEngine3();
    finishSetupLite(e);
    armPhase(e, { activeIndex: 0 });
    e.gainSkill(0, "fangzhu"); // 空标记容器入槽(写侧不产键)
    const mirror = makeEngine3(1); // 种子无关:恢复覆盖 rngState
    mirror.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
    const slot = heldSkillOf(mirror.players[0], "fangzhu");
    expect(slot.marks).toBe(0);
    setStamina(mirror, 0, 90); // 挨打 10:写标记不炸
    expect(slot.marks).toBe(10);
    expect(mirror.pendingSkillChoices.length).toBe(0); // 10 < 60 不挂待决
  });
});

describe("bot 放逐决策", () => {
  it("bot 放逐:满发,目标=净身价领跑者;无合法目标才放弃", () => {
    const e = makeEngine();
    finishSetupLite(e);
    setBot(e, 1, true);
    e.gainSkill(1, "fangzhu");
    setCash(e, 0, 20000); // 座位 0 为身价领跑者
    setCash(e, 1, 100);
    setStamina(e, 1, 30); // bot 损失 70:攒满挂问
    expect(e.turnPhase).toBe("AwaitingSkillChoice");
    // 决策单源直测:目标=领跑者座位 0
    expect(botSkillChoiceDecision(e, 1)).toEqual({ use: true, targetSeat: 0 });
    botAct(e);
    expect(e.players[0].skipTurns).toBe(1);
    expect(heldSkillOf(e.players[1], "fangzhu").marks).toBe(0);
  });

  it("bot 放逐无合法目标时放弃，保留标记", () => {
    const e = makeEngine();
    finishSetupLite(e);
    setBot(e, 1, true);
    e.gainSkill(1, "fangzhu");
    e.players[0].isBankrupt = true; // 唯一他座出局(种植件语义:纯布景印)
    setStamina(e, 1, 30);
    expect(e.turnPhase).toBe("AwaitingSkillChoice");
    expect(botSkillChoiceDecision(e, 1)).toEqual({ use: false });
    botAct(e);
    expect(e.turnPhase).toBe("Roll");
    expect(heldSkillOf(e.players[1], "fangzhu").marks).toBe(70);
  });
});
