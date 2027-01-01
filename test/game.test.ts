import { answerRoundSkillDraft } from "./round-skill-answers";
import { describe, it, expect } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { netWorth } from "@dafung/core/engine/networth";
import { botAct } from "@dafung/core/engine/bot";
import { freeProperty, landActiveAt } from "./city-route";
import {
  armPhase,
  armVisitor,
  giveJinnang,
  giveTreasure,
  grantProperty,
  leaveSkillCandidates,
  pinDice,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import {
  makeEngine,
  finishSetupWithoutJinnang as finishSetup,
  passJinnang,
} from "./guanzhong-opening";

describe("开局三段式", () => {
  it("六席在分配国号后按种子随机排列一次", () => {
    const seats = Array.from({ length: 6 }, (_, i) => ({ name: `P${i + 1}`, isBot: false }));
    const e = makeEngine(42, seats);
    e.beginCapitalSelection();
    expect(e.setupPhase).toBe("PickCapital");
    expect(e.snapshot().draftOrder).toEqual([4, 2, 1, 3, 5, 0]);
    expect(e.currentSetupPlayerIndex).toBe(4);
    const started = e.snapshot();
    e.beginCapitalSelection();
    expect(e.snapshot()).toEqual(started);
  });

  it("选都完成进入 Playing,每位玩家都有都城", () => {
    const e = makeEngine(1);
    finishSetup(e);
    expect(e.phase).toBe("Playing");
    expect(e.turnPhase).toBe("Roll");
    expect(e.players.every((p) => p.capitalIndex >= 0)).toBe(true);
  });

  it("选都扣城价,玩家站在自己都城", () => {
    const e = makeEngine(1);
    finishSetup(e);
    for (const p of e.players) {
      const def = e.catalog.get(e.board.at(p.capitalIndex).propertyId)!;
      expect(p.cash).toBe(10000 - def.purchasePrice); // 此用例用 10000 两开局。
      expect(p.position).toBe(p.capitalIndex);
    }
  });

  it("支持 8 人开局(#29):每人都有都城、颜色与国号", () => {
    const seats = Array.from({ length: 8 }, (_, i) => ({ name: `P${i + 1}`, isBot: true }));
    const e = makeEngine(11, seats);
    finishSetup(e);
    expect(e.players).toHaveLength(8);
    expect(e.players.every((p) => p.capitalIndex >= 0)).toBe(true);
    expect(new Set(e.players.map((p) => p.colorIndex)).size).toBe(8);
    expect(new Set(e.players.map((p) => p.guohao)).size).toBe(8);
  });

  it("9 座位被拒绝(上限 8)", () => {
    const seats = Array.from({ length: 9 }, (_, i) => ({ name: `P${i + 1}`, isBot: true }));
    expect(() => makeEngine(11, seats)).toThrow("2–8");
  });

  it("AI 自动选都(全 bot 局也能完成 setup)", () => {
    const e = makeEngine(3, [
      { name: "A", isBot: true },
      { name: "B", isBot: true },
    ]);
    finishSetup(e);
    expect(e.phase).toBe("Playing");
    expect(e.players.every((p) => p.capitalIndex >= 0)).toBe(true);
  });
});

/** 驱动当前玩家完成回合(默认抉择),直到进入下一玩家 Roll 或 GameOver。 */
function autoResolve(e: GameEngine) {
  let guard = 0;
  while (e.turnPhase !== "Roll" && e.turnPhase !== "GameOver" && guard++ < 20) {
    if (e.turnPhase === "AwaitingDecision") e.endDecision();
    else if (e.turnPhase === "AwaitingTreasureOwner") e.resolveTreasureOwner({ type: "skip" });
    else if (e.turnPhase === "AwaitingBankruptcySettle") e.declareBankruptcy();
    else if (e.pendingReaction?.view.kind === "march")
      e.respondReaction(e.pendingReaction.view.ownerSeat, false);
    else break;
  }
}

describe("回合与胜负", () => {
  it("掷骰移动后离开 Roll 阶段", () => {
    const e = makeEngine(7);
    finishSetup(e);
    passJinnang(e).rollAndMove();
    expect(e.presentation.lastRoll).not.toBeNull();
    expect(e.presentation.lastMove).not.toBeNull(); // 掷骰后已移动
  });

  it("回合结束后仍保留 presentation.lastRoll 和 lastMove", () => {
    const e = makeEngine(1);
    finishSetup(e);
    passJinnang(e).rollAndMove();
    autoResolve(e);
    expect(e.presentation.lastRoll).not.toBeNull();
    expect(e.presentation.lastMove).not.toBeNull();
  });

  it("目标身价达标触发胜利", () => {
    // 极低目标:选都后身价远超,第一次 endTurn 即胜
    const e = makeEngine(1, undefined, { targetNetWorth: 100 });
    finishSetup(e);
    expect(netWorth(e.activePlayer)).toBeGreaterThan(100);
    passJinnang(e).rollAndMove(); // 落格
    autoResolve(e); // 完成默认抉择 → endTurn → 胜负检测
    expect(e.isOver).toBe(true);
    expect(e.winner).not.toBeNull();
    expect(e.winReason).toBe("TargetNetWorth");
  });

  it("未达标则切换到下一位玩家", () => {
    const e = makeEngine(2, undefined, { targetNetWorth: 100000 }); // 高目标,不会达标
    finishSetup(e);
    setJinnangPiles(e, ["识破诡计"], []);
    const first = e.activePlayer.id;
    passJinnang(e).rollAndMove();
    autoResolve(e);
    expect(e.isOver).toBe(false);
    expect(e.activePlayer.id).not.toBe(first);
    expect(e.turnPhase).toBe("Roll");
  });

  it("非决策阶段调用决策操作被安全忽略", () => {
    const e = makeEngine(1);
    finishSetup(e);
    // Roll 阶段调 buyProperty,应忽略不崩
    expect(() => e.buyProperty()).not.toThrow();
    expect(e.turnPhase).toBe("Roll");
  });

  it("snapshot 暴露完整可观测状态", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const s = e.snapshot();
    expect(s.phase).toBe("Playing");
    expect(s.players.length).toBe(2);
    expect(s.players[0]).toHaveProperty("cash");
    expect(s.players[0]).toHaveProperty("netWorth");
    expect(s.players[0]).toHaveProperty("position");
    expect(s.activeIndex).toBeGreaterThanOrEqual(0);
  });
});

describe("诸侯技能", () => {
  it("急行令把行军加到六步，原骰四点不触发六六大顺", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const seat = e.activeIndex;
    e.gainSkill(seat, "zhijin");
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    giveJinnang(e, seat, ["急行令"]);
    expect(e.submitCommand({ type: "useJinnang", cardId: "急行令" })).toBeUndefined();
    pinDice(e, "march", [4]);
    expect(e.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    expect(e.gameEvents.find((event) => event.kind === "diceRolled")).toMatchObject({
      die: 4,
      totalSteps: 6,
    });
    expect(e.gameEvents.some((event) => event.kind === "skillFired")).toBe(false);
  });

  it("行军掷出 6 点时，六六大顺的持有者获得 50 两", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const holder = e.players[1];
    e.gainSkill(1, "zhijin");
    const cash0 = holder.cash;
    e.dispatchMoment("DieRolled", { subject: 0, die: 6, totalSteps: 6 });
    expect(holder.cash).toBe(cash0 + 50);
    const cash1 = holder.cash;
    e.dispatchMoment("DieRolled", { subject: 0, die: 3, totalSteps: 3 });
    expect(holder.cash).toBe(cash1); // 非 6 不加
  });

  it("轮中换入渔翁得利只看此后的付款，同轮额外回合不重领，次轮恢复", () => {
    const game = makeEngine(1);
    finishSetup(game);
    const seat = game.activeIndex;
    const payer = 1 - seat;
    const held = game.activePlayer;
    game.gainSkill(payer, "suifeng");
    leaveSkillCandidates(game, seat, "zhiheng", ["yuli"]);
    armPhase(game, { turnPhase: "AwaitingJinnang" });
    giveJinnang(game, seat, ["横征暴敛", "随机应变", "横征暴敛", "挟天子以令诸侯"]);
    setJinnangPiles(game, Array(8).fill("横征暴敛"), []);
    const play = (cardId: string) =>
      expect(game.submitCommand({ type: "useJinnang", cardId, handIndex: 0 })).toBeUndefined();
    const start = held.cash;
    play("横征暴敛");
    play("随机应变");
    expect(
      game.submitCommand({
        type: "resolveSkillSwap",
        action: "replace",
        oldSkillId: held.heldSkills[0].skillId,
        newSkillId: "yuli",
      }),
    ).toBeUndefined();
    expect(held.cash).toBe(start + 20);
    play("横征暴敛");
    expect(held.cash).toBe(start + 55);
    play("挟天子以令诸侯");
    const beforeExtra = game.players[payer].cash;
    game.endTurn();
    expect(game.players[payer].cash).toBe(beforeExtra + 8);
    expect(game.activeIndex).toBe(seat);
    expect(game.round).toBe(1);
    play("横征暴敛");
    expect(held.cash).toBe(start + 75);
    game.endTurn();
    game.endTurn();
    answerRoundSkillDraft(game);
    expect(game.round).toBe(2);
    const next = held.cash;
    play("横征暴敛");
    expect(held.cash).toBe(next + 35);
  });

  it.each([6, 8])("%i 席由首位选都者先行，再按座次走完整轮", (seatCount) => {
    const seats = Array.from({ length: seatCount }, (_, i) => ({
      name: `P${i + 1}`,
      isBot: false,
    }));
    const e = makeEngine(42, seats, { targetNetWorth: 100000 });
    finishSetup(e);
    const first = e.draftOrder[0];
    expect(e.roundAnchor).toBe(first);
    for (let i = 0; i < seatCount; i++) {
      expect(e.activeIndex).toBe((first + i) % seatCount);
      expect(e.round).toBe(1);
      expect(e.turnNumber).toBe(i + 1);
      passJinnang(e).rollAndMove();
      autoResolve(e);
    }
    expect(e.round).toBe(2);
    answerRoundSkillDraft(e);
    expect(e.activeIndex).toBe(first);
    expect(e.turnNumber).toBe(seatCount + 1);
  });
});

describe("经过都城必停(无驻跸/继续抉择)", () => {
  it("路过自己都城(落点非都城):无论剩几步都停在都城,补给,回合结束", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const p = e.activePlayer;
    placePlayer(e, e.activeIndex, e.board.at(p.capitalIndex - 1).index);
    pinDice(e, "march", [3]);
    const cash0 = p.cash;
    const nextIdx = e.players.findIndex((x) => x !== p);
    passJinnang(e).rollAndMove();

    expect(p.position).toBe(p.capitalIndex);
    expect(p.cash).toBe(cash0 + e.capitalSupplyOf(p).supply);
    expect(["Roll", "AwaitingJinnang"]).toContain(e.turnPhase);
    expect(e.activeIndex).toBe(nextIdx);
    expect(e.log.some((ev) => ev.category === "halt" && ev.brief.includes("军至都城"))).toBe(true);
    const mv = e.presentation.lastMove!;
    expect(mv.landIndex).toBe(p.capitalIndex);
    expect(mv.traversed).toEqual([p.capitalIndex]);
  });

  it("bot 适配:经过都城时 rollAndMove 直接结算必停,bot 驱动序列无中间卡点", () => {
    const e = makeEngine(5, [
      { name: "A", isBot: true, guohao: "魏" },
      { name: "B", isBot: true, guohao: "蜀" },
    ]);
    finishSetup(e);
    const p = e.activePlayer;
    placePlayer(e, e.activeIndex, e.board.at(p.capitalIndex - 1).index);
    botAct(e); // Roll → rollAndMove:必停(或恰落都城)在引擎内直接结算
    expect(p.position).toBe(p.capitalIndex);
    // 无 AwaitingCapitalHalt 可停:botAct 持续驱动必然推进(不再依赖 halt/continue 抉择)
    const t0 = e.turnNumber;
    let guard = 0;
    while (!e.isOver && guard++ < 30) botAct(e);
    expect(e.turnNumber).toBeGreaterThan(t0); // 驱动序列持续推进,无卡死
  });
});

describe("decisionOwner(决策归属统一查询)", () => {
  it("常规相位 = activeIndex(Roll/Land/AwaitingDecision)", () => {
    const e = makeEngine(1);
    finishSetup(e);
    expect(e.turnPhase).toBe("Roll");
    expect(e.decisionOwner).toBe(e.activeIndex);
    placePlayer(e, e.activeIndex, freeProperty(e).tile.index);
    armPhase(e, { turnPhase: "Land" });
    expect(e.decisionOwner).toBe(e.activeIndex);
    e.resolveLanding();
    expect(e.turnPhase).toBe("AwaitingDecision");
    expect(e.decisionOwner).toBe(e.activeIndex);
  });

  it("AwaitingTreasureOwner = 城主座位(≠ 访客)", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const mover = e.activePlayer;
    const owner = e.players.find((p) => p !== mover)!;
    const ownerIdx = e.players.indexOf(owner);
    const propertyId = e.board.at(owner.capitalIndex).propertyId;
    armVisitor(e, propertyId, ownerIdx);
    armPhase(e, { turnPhase: "AwaitingTreasureOwner" });
    expect(e.decisionOwner).toBe(ownerIdx);
    expect(e.decisionOwner).not.toBe(e.activeIndex);
  });

  it("等待城主时丢失交涉记录，不能将抉择交给访客", () => {
    const e = makeEngine(1);
    finishSetup(e);
    armPhase(e, { turnPhase: "AwaitingTreasureOwner" });
    expect(() => e.decisionOwner).toThrow("珍宝交涉缺少城主记录");
  });

  it("恢复珍宝交涉时拒绝不存在的城主座位", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const propertyId = e.board.at(e.players[0].capitalIndex).propertyId;
    const snapshot = e.snapshot();
    snapshot.turnPhase = "AwaitingTreasureOwner";
    snapshot.treasureVisitor = { propertyId, ownerIdx: e.players.length };
    expect(() => e.restoreFromSnapshot(snapshot)).toThrow("珍宝交涉的城主座位无效");
  });
});

describe("地产规则(等级 1–4 级 / 购入即 1 级 / 无过路费升级费)", () => {
  it("购买:获 1 级城池", () => {
    const e = makeEngine(5);
    finishSetup(e);
    const mover = e.activePlayer;
    const { tile, def } = freeProperty(e);
    landActiveAt(e, tile.index);
    expect(e.turnPhase as string).toBe("AwaitingDecision");
    e.buyProperty();
    expect(mover.properties.find((x) => x.propertyId === def.id)!.level).toBe(1);
  });

  it("无主城拒绝城防升级后保留购地选择", () => {
    const e = makeEngine(5);
    finishSetup(e);
    const { tile, def } = freeProperty(e);
    landActiveAt(e, tile.index);
    const seat = e.activeIndex;
    const reason = e.submitCommand({ type: "upgradeProperty" });
    expect(e.activeIndex).toBe(seat);
    expect(e.turnPhase).toBe("AwaitingDecision");
    expect(reason).toBe("未持有该城");
    expect(e.submitCommand({ type: "buyProperty" })).toBeUndefined();
    expect(e.findOwner(def.id)).toBe(e.players[seat]);
  });

  function gameWithOpponentCity() {
    const e = makeEngine(5);
    finishSetup(e);
    const { tile, def } = freeProperty(e);
    const ownerSeat = 1 - e.activeIndex;
    grantProperty(e, ownerSeat, def.id, 1);
    return { e, mover: e.activePlayer, owner: e.players[ownerSeat], tile, def };
  }

  it("到达他人城池:不升级(无珍宝 → 无事发生,双方现金不变)", () => {
    const { e, mover, owner, tile, def } = gameWithOpponentCity();
    const cash0 = mover.cash;
    landActiveAt(e, tile.index);
    // 城主无珍宝 → 无事发生;等级不变(升级只挂在公道买卖成交上)
    expect(owner.properties.find((x) => x.propertyId === def.id)!.level).toBe(1);
    expect(mover.cash).toBe(cash0);
    expect(e.activePlayer).toBe(owner);
  });

  it("公道买卖成交:城池 +1 级;坐地起价/不交易不升级", () => {
    const { e, mover, owner, def } = gameWithOpponentCity();
    const holding = () => owner.properties.find((x) => x.propertyId === def.id)!;
    /** 手工置 AwaitingTreasureOwner(endTurn 会推进 activeIndex,每步拨回访客)。 */
    const armTrade = (treasureId: string) => {
      armPhase(e, { activeIndex: e.players.indexOf(mover), turnPhase: "AwaitingTreasureOwner" });
      armVisitor(e, def.id, e.players.indexOf(owner));
      giveTreasure(e, e.players.indexOf(owner), [{ id: treasureId, name: "测试珍宝", level: 1 }]);
    };

    // fair:成交 → 1→2 级,访客得宝
    armTrade("t-fair");
    e.resolveTreasureOwner({ type: "fair", treasureId: "t-fair" });
    expect(holding().level).toBe(2);
    expect(mover.treasures).toHaveLength(1);

    // premium:不升级
    armTrade("t-premium");
    e.resolveTreasureOwner({ type: "premium", treasureId: "t-premium" });
    expect(holding().level).toBe(2);

    // skip:不升级
    armTrade("t-skip");
    e.resolveTreasureOwner({ type: "skip" });
    expect(holding().level).toBe(2);
  });

  it("到达己城可免费升级城防，现金不变", () => {
    const e = makeEngine(5);
    finishSetup(e);
    const me = e.activePlayer;
    const { tile, def } = freeProperty(e);
    grantProperty(e, e.activeIndex, def.id, 1);
    landActiveAt(e, tile.index);
    expect(e.turnPhase as string).toBe("AwaitingDecision");
    const cash0 = me.cash;
    e.upgradeProperty();
    expect(me.properties.find((x) => x.propertyId === def.id)!.level).toBe(2);
    expect(me.cash).toBe(cash0); // 升级免费
  });
});
