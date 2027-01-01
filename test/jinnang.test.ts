// 锦囊系统单测(#122/T1):目录数据校验 + 引擎缝(发牌/无上限抽干/抽空/快照往返/日志不泄牌)。
// 缝约定:只测引擎公共面(构造/公共方法/snapshot/log),不碰私有中间态。
import { describe, it, expect } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { makeEngine, finishSetup } from "./guanzhong-opening";
import { recordMomentCtx } from "./moment-trace";
import { armUnopposedJinnang as armJinnang } from "./jinnang-hand";
import { createDice } from "@dafung/core/engine/dice";
import { TREASURES } from "@dafung/core/engine/treasures";
import { beginGameEventBatch } from "@dafung/core/engine/game-events";
import {
  JINNANG_CARDS,
  JINNANG_DECK_LIST,
  buildJinnangDeck,
  jinnangCardOf,
} from "@dafung/core/engine/jinnang";

describe("锦囊目录(数据校验)", () => {
  it("锦囊 id 唯一且文案非空", () => {
    expect(new Set(JINNANG_CARDS.map((c) => c.id)).size).toBe(JINNANG_CARDS.length);
    for (const c of JINNANG_CARDS) {
      expect(c.text.trim()).not.toBe("");
      expect(c.tags.length).toBeGreaterThanOrEqual(1);
      expect(c.tags.length).toBeLessThanOrEqual(2);
    }
  });

  it("标签只用 谋/攻/守/援/即时;目标域五域之一(#281:即时=反应锦囊,reaction=纯反应牌;#1389:one-city=城指向)", () => {
    const tags = new Set(["谋", "攻", "守", "援", "即时"]);
    const domains = new Set(["self", "one", "all-others", "one-city", "reaction"]);
    for (const c of JINNANG_CARDS) {
      for (const t of c.tags) expect(tags.has(t)).toBe(true);
      expect(domains.has(c.targetDomain)).toBe(true);
    }
  });

  it("即时牌都只能在响应窗使用", () => {
    const instant = JINNANG_CARDS.filter((c) => c.tags.includes("即时"));
    expect(instant.map((c) => c.id).sort()).toEqual(["半路杀出", "略胜一筹", "识破诡计"]);
    for (const c of instant) {
      expect(c.targetDomain).toBe("reaction"); // 纯反应牌:只在响应窗打出
    }
  });

  it("牌库按目录 copies 展平", () => {
    expect(JINNANG_CARDS).toHaveLength(20);
    expect(JINNANG_DECK_LIST).toHaveLength(120);
    const counts = new Map(JINNANG_CARDS.map((c) => [c.id, 0]));
    for (const id of JINNANG_DECK_LIST) counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const c of JINNANG_CARDS) {
      expect(counts.get(c.id)).toBe(c.copies);
    }
    expect(JINNANG_CARDS.find((c) => c.id === "兵粮寸断")?.copies).toBe(2);
    expect(JINNANG_CARDS.find((c) => c.id === "半路杀出")?.copies).toBe(6);
    expect(jinnangCardOf("过河拆桥")).toMatchObject({ copies: 4, tags: ["谋"] });
  });

  it("buildJinnangDeck 同 seed 同牌序，配置的牌无遗漏", () => {
    const a = buildJinnangDeck(createDice(7));
    const b = buildJinnangDeck(createDice(7));
    expect(a).toEqual(b);
    expect([...a].sort()).toEqual([...JINNANG_DECK_LIST].sort());
  });

  it("未知 id 查牌面直接抛错", () => {
    expect(() => jinnangCardOf("无中生有")).toThrow();
  });
});

describe("锦囊发牌(引擎缝)", () => {
  it.each([4, 6, 8])("%i 席仅发起手锦囊与首轮例行摸牌", (count) => {
    const game = makeEngine(
      42,
      Array.from({ length: count }, (_, i) => ({ name: `P${i}`, isBot: false })),
    );
    finishSetup(game);
    expect(game.gameEvents.find((e) => e.kind === "gameStarted")?.jinnangDeckCount).toBe(
      JINNANG_DECK_LIST.length - count * 2,
    );
    for (let i = 1; i < count; i++) game.endTurn();
    expect(game.jinnangDeckCount).toBe(JINNANG_DECK_LIST.length - count * 4);
    expect(game.players.every((p) => p.jinnangHandCount === 4)).toBe(true);
  });

  it("每人发 2 张起手锦囊，首个实际回合在出牌前再摸 2 张", () => {
    const e = makeEngine(42, [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: true },
      { name: "C", isBot: true },
    ]);
    finishSetup(e);
    expect(e.phase).toBe("Playing");
    expect(e.activePlayer.jinnangHandCount).toBe(4);
    expect(e.players.filter((p) => p !== e.activePlayer).map((p) => p.jinnangHandCount)).toEqual([
      2, 2,
    ]);
    expect(e.jinnangDeckCount).toBe(JINNANG_DECK_LIST.length - 8);
    expect(e.gameEvents.filter((event) => event.kind === "jinnangDrawn")).toEqual([
      expect.objectContaining({
        seat: e.activeIndex,
        turn: 1,
        count: 2,
        cardIds: e.activePlayer.jinnangHand.slice(2),
      }),
    ]);
    expect(e.matchStatistics.seats[e.activeIndex].cards.drawn).toBe(2);
  });

  it("同 seed 同发牌(牌序确定性贯穿到手上)", () => {
    const seats = [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: true },
    ];
    const e1 = makeEngine(9, seats);
    const e2 = makeEngine(9, seats);
    finishSetup(e1);
    finishSetup(e2);
    expect(e1.players.map((p) => p.jinnangHand)).toEqual(e2.players.map((p) => p.jinnangHand));
    expect(e1.jinnangDeck).toEqual(e2.jinnangDeck);
  });

  it("手牌无上限(#250)，单人可持整副牌", () => {
    const e = makeEngine(5);
    finishSetup(e);
    const p = e.players[0];
    // 把对手起手牌收回牌库，供同一人抽完整副。
    setJinnangPiles(e, [...e.players[1].jinnangHand, ...e.jinnangDeck], []);
    giveJinnang(e, 1, []);
    e.drawJinnang(0, e.jinnangDeckCount);
    expect(p.jinnangHand.length).toBe(JINNANG_DECK_LIST.length);
    expect(p.jinnangHandCount).toBe(JINNANG_DECK_LIST.length);
    expect(e.jinnangDeck).toEqual([]);
    expect(e.jinnangDeckCount).toBe(0);
    expect(e.jinnangDiscard).toEqual([]); // 无作废:满手作废已废除
  });

  it("牌库和弃牌都空时保留原手牌，发出 jinnangExhausted", () => {
    const e = makeEngine(3);
    finishSetup(e);
    setJinnangPiles(e, [], []);
    const handBefore = e.players[0].jinnangHand.length;
    e.drawJinnang(0, 2);
    expect(e.players[0].jinnangHand.length).toBe(handBefore);
    expect(e.jinnangDiscard.length).toBe(0);
    expect(e.snapshot().events.filter((x) => x.kind === "jinnangExhausted")).toMatchObject([
      { seat: 0 },
    ]);
  });

  it("摸牌阶段只剩一张时按实得结算，不误报牌库已空", () => {
    const e = makeEngine();
    finishSetup(e);
    const next = 1 - e.activeIndex;
    giveJinnang(e, next, ["急行令"]);
    setJinnangPiles(e, ["识破诡计"], []);
    armPhase(e, { turnPhase: "AwaitingDecision" });
    e.submitCommand({ type: "endDecision" });

    expect(
      e.gameEvents.filter(({ kind }) => kind === "jinnangDrawn" || kind === "jinnangExhausted"),
    ).toMatchObject([{ kind: "jinnangDrawn", seat: next, cardIds: ["识破诡计"], count: 1 }]);
    expect(e.activePlayer.jinnangHand).toEqual(["急行令", "识破诡计"]);
    expect(e.matchStatistics.seats[next].cards.drawn).toBe(1);
  });

  it("摸牌后按完整牌列读取公开张数，快照恢复后保持一致", () => {
    const e = makeEngine(17);
    finishSetup(e);
    const d0 = e.jinnangDeckCount;
    e.drawJinnang(0, 2);
    expect(e.players[0].jinnangHandCount).toBe(e.players[0].jinnangHand.length);
    expect(e.jinnangDeckCount).toBe(d0 - 2);
    const snap = e.snapshot();
    const e2 = makeEngine(1);
    e2.restoreFromSnapshot(snap);
    expect(e2.players[0].jinnangHandCount).toBe(e.players[0].jinnangHandCount);
    expect(e2.jinnangDeckCount).toBe(e.jinnangDeckCount);
  });

  it("对局日志不落手牌内容(ADR-0016):抽牌行只有「抽了一张锦囊」", () => {
    const e = makeEngine(11);
    finishSetup(e);
    e.drawJinnang(0, 2);
    const logStr = JSON.stringify(e.log);
    for (const card of JINNANG_CARDS) {
      expect(logStr.includes(card.id)).toBe(false);
    }
    expect(JSON.stringify(e.log).includes("抽了一张锦囊")).toBe(true);
  });
});

// ──────────────────────────── 弃牌堆洗回(牌库耗尽机制)────────────────────────────
describe("弃牌堆洗回(牌库耗尽)", () => {
  /** 循环读数(牌只在三处,#198 守恒同口径):牌库+弃堆+在世者手牌。 */
  function circulation(e: GameEngine): number {
    return (
      e.jinnangDeck.length +
      e.jinnangDiscard.length +
      e.players.filter((x) => !x.isBankrupt).reduce((s, x) => s + x.jinnangHand.length, 0)
    );
  }

  it("洗回前后锦囊总数守恒，十四张寻宝仍在牌库或各席手中", () => {
    const e = makeEngine(7);
    finishSetup(e);
    expect(circulation(e)).toBe(JINNANG_DECK_LIST.length);
    setJinnangPiles(e, [], [...e.jinnangDiscard, ...e.jinnangDeck]);
    expect(circulation(e)).toBe(JINNANG_DECK_LIST.length);
    e.drawJinnang(0, 2);
    expect(circulation(e)).toBe(JINNANG_DECK_LIST.length);
    const cards = [...e.jinnangDeck, ...e.players.flatMap((p) => p.jinnangHand)];
    expect(cards.filter((id) => id === "寻宝")).toHaveLength(14);
  });

  it("牌库抽空时洗回弃牌并继续摸牌，战报和事件记录洗回张数", () => {
    const e = makeEngine(7);
    finishSetup(e);
    setJinnangPiles(e, [], ["横征暴敛", "军情密探", "识破诡计"]);
    const handBefore = e.players[0].jinnangHand.length;
    expect(e.drawJinnang(0, 2)).toBe(2);
    expect(e.jinnangDiscard).toEqual([]); // 洗回即清空
    expect(e.jinnangDeck.length).toBe(1); // 3 洗回 − 抽 2
    expect(e.jinnangDeckCount).toBe(1);
    expect(e.players[0].jinnangHand.length).toBe(handBefore + 2);
    // 事件只带张数不带牌 id(洗后牌序是暗信息,ADR-0016)
    const ev = e.snapshot().events.find((x) => x.kind === "jinnangReshuffled");
    expect(ev).toMatchObject({ kind: "jinnangReshuffled", seat: 0, count: 3 });
    expect(Object.keys(ev!).sort()).toEqual(["count", "kind", "round", "seat", "turn"]);
    // 战报:机读前缀归 jinnang 类,同不落牌名
    const reshuffleLog = e.log.find((l) => l.detail.includes("jinnangReshuffle"));
    expect(reshuffleLog?.detail).toContain("count=3");
  });

  it("双空:牌库与弃堆皆空 → 落空零转移,不产洗回事件", () => {
    const e = makeEngine(7);
    finishSetup(e);
    setJinnangPiles(e, [], []);
    const before = circulation(e);
    expect(e.drawJinnang(0, 3)).toBe(0);
    expect(circulation(e)).toBe(before);
    expect(e.snapshot().events.some((x) => x.kind === "jinnangReshuffled")).toBe(false);
    expect(e.snapshot().events.some((x) => x.kind === "jinnangExhausted")).toBe(true);
  });

  it("确定性:同 seed+同指令序列,两局洗回后牌库牌序一致", () => {
    const seats = [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: true },
    ];
    const e1 = makeEngine(13, seats);
    const e2 = makeEngine(13, seats);
    finishSetup(e1);
    finishSetup(e2);
    for (const e of [e1, e2]) {
      setJinnangPiles(e, [], ["横征暴敛", "军情密探", "识破诡计", "兵粮寸断"]);
    }
    e1.drawJinnang(0, 2);
    e2.drawJinnang(0, 2);
    expect(e1.jinnangDeck).toEqual(e2.jinnangDeck); // 同骰序洗回:牌序逐张一致
    expect(e1.players.map((p) => p.jinnangHand)).toEqual(e2.players.map((p) => p.jinnangHand));
  });
});

describe("锦囊快照往返(恢复/联机一致性)", () => {
  it("snapshot → restore:手牌/牌库/弃牌堆逐项一致", () => {
    const e = makeEngine(21);
    finishSetup(e);
    e.drawJinnang(0, 2);
    e.drawJinnang(1, 1);
    const snap = e.snapshot();
    const e2 = makeEngine(999); // 不同 seed 的空引擎,纯靠快照恢复
    e2.restoreFromSnapshot(snap);
    expect(e2.players.map((p) => p.jinnangHand)).toEqual(e.players.map((p) => p.jinnangHand));
    expect(e2.jinnangDeck).toEqual(e.jinnangDeck);
    expect(e2.jinnangDiscard).toEqual(e.jinnangDiscard);
  });
});

// ──────────────────────────── 使用回路(T2)────────────────────────────
import { botAct } from "@dafung/core/engine/bot";
import { hasUsableJinnang } from "@dafung/core/engine/choices";

function play(game: GameEngine, cardId: string, target: number) {
  const card = { type: "useJinnang", cardId } as const;
  expect(game.submitCommand(card)).toBeUndefined();
  expect(game.submitCommand({ ...card, targets: [target] })).toBeUndefined();
}

describe("过河拆桥", () => {
  it.each([
    { action: "不出", target: ["识破诡计"], result: "弃置【识破诡计】" },
    { action: "识破", target: ["识破诡计"], result: "此计落空" },
    { action: "反识破", target: ["识破诡计"], result: "无牌可弃" },
    { action: "反识破", target: ["识破诡计", "冲车"], result: "弃置【冲车】" },
  ])("$action 后战报记录 $result，弃置不算打出", ({ action, target, result }) => {
    const game = makeEngine();
    armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const restore = action === "反识破";
    giveJinnang(game, 0, restore ? ["过河拆桥", "识破诡计"] : ["过河拆桥"]);
    giveJinnang(game, 1, [...target]);
    const before = game.snapshot().rngState;
    play(game, "过河拆桥", 1);
    const counter = {
      type: "respondReaction",
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    } as const;
    if (action === "不出") game.submitCommand({ type: "respondReaction", seat: 1, use: false });
    else game.submitCommand({ ...counter, seat: 1 });
    if (restore) game.submitCommand({ ...counter, seat: 0 });

    expect(game.log.at(-1)?.brief).toContain(result);
    expect(game.turnPhase).toBe("Roll");
    expect(game.players.every((p) => p.jinnangHandCount === 0)).toBe(true);
    expect(game.matchStatistics.seats[1].cards.played).toBe(action === "不出" ? 0 : 1);
    expect(game.jinnangDiscard).toEqual(["过河拆桥", ...(restore ? ["识破诡计"] : []), ...target]);
    if (action !== "不出" && target.length === 1) expect(game.snapshot().rngState).toBe(before);
  });

  it.each([false, true])("八席两人拆空末位，首动是否跳过摸牌取决于兵粮寸断（%s）", (skip) => {
    const game = makeEngine(
      42,
      Array.from({ length: 8 }, (_, i) => ({ name: `P${i}`, isBot: false })),
    );
    finishSetup(game);
    const first = game.activeIndex;
    const last = (first + 7) % 8;
    giveJinnang(game, first, ["过河拆桥", "投石", "冲车", "增援"]);
    giveJinnang(game, (first + 1) % 8, ["过河拆桥", "兵粮寸断"]);
    giveJinnang(game, last, ["冲车", "急行令"]);
    play(game, "过河拆桥", last);
    game.endTurn();
    play(game, "过河拆桥", last);
    expect(game.players[last].jinnangHand).toEqual([]);
    if (skip) play(game, "兵粮寸断", last);
    for (let i = 2; i < 8; i++) game.endTurn();
    expect(game.activeIndex).toBe(last);
    expect(game.activePlayer.jinnangHandCount).toBe(skip ? 0 : 2);
    expect(game.activePlayer.skipNextDraw).toBe(false);
    const held = game.players.reduce((count, p) => count + p.jinnangHandCount, 0);
    expect(game.jinnangDeckCount + game.jinnangDiscard.length + held).toBe(
      JINNANG_DECK_LIST.length,
    );
  });
});

describe("锦囊使用回路(T2)", () => {
  it("回合开始有可用牌 → 相位入 AwaitingJinnang;今不用 → Roll", () => {
    const e = makeEngine(42);
    finishSetup(e);
    armJinnang(e, ["横征暴敛"]);
    expect(e.turnPhase).toBe("AwaitingJinnang");
    e.resolveJinnang(null);
    expect(e.turnPhase).toBe("Roll");
  });

  it("唯反应牌不进「出牌阶段」(#281):灰置「唯反应」、hasUsableJinnang 不计、用牌命令被拒", () => {
    const e = makeEngine(42);
    finishSetup(e);
    const p = armJinnang(e, ["识破诡计"]);
    const opt = e.choicesFor().find((o) => o.id === "识破诡计");
    expect(opt?.available).toBe(false);
    expect(opt?.reason).toBe("仅可在应答时打出");
    e.resolveJinnang("识破诡计"); // 硬闯:引擎按选项集拒绝(牌未消耗)
    expect(p.jinnangHand).toEqual(["识破诡计"]);
    expect(p.jinnangHandCount).toBe(1);
    expect(e.jinnangDiscard).not.toContain("识破诡计");
    expect(e.turnPhase).toBe("AwaitingJinnang"); // 未收卷:今不用才收
    e.resolveJinnang(null);
    expect(e.turnPhase).toBe("Roll");
  });

  it("持唯反应牌不触发「出牌阶段」(hasUsableJinnang 不计纯反应牌,#281)", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null); // 清开局卷轴
    armJinnang(e, ["识破诡计"]);
    e.turnPhase = "Roll";
    expect(hasUsableJinnang(e)).toBe(false); // 纯反应手牌=无可用药:掷骰前不弹卷轴
  });

  it("同一出牌阶段可以连续打出同标签锦囊，直至无牌可出", () => {
    const e = makeEngine(42);
    finishSetup(e);
    const user = armJinnang(e, ["军情密探", "军情密探"]);
    const target = e.players.indexOf(user) === 0 ? 1 : 0;
    giveJinnang(e, target, []);
    e.submitCommand({ type: "useJinnang", cardId: "军情密探" });
    e.submitCommand({ type: "useJinnang", cardId: "军情密探", targets: [target] });
    expect(e.turnPhase).toBe("AwaitingJinnang");
    expect(e.choicesFor().find((option) => option.id === "军情密探")).toMatchObject({
      available: true,
      cardTags: ["谋"],
    });
    e.submitCommand({ type: "useJinnang", cardId: "军情密探" });
    e.submitCommand({ type: "useJinnang", cardId: "军情密探", targets: [target] });
    expect(user.jinnangHand).toEqual([]);
    expect(e.jinnangDiscard).toEqual(["军情密探", "军情密探"]);
    expect(e.turnPhase).toBe("Roll");
  });

  it("取消选城不计次，打满三张「攻」后仍可断粮、征银和夺宝", () => {
    const e = makeEngine();
    armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    grantProperty(e, 1, e.board.at(1).propertyId, 1);
    giveTreasure(e, 1, [TREASURES[0]]);
    const attacks = ["投石", "投石", "冲车"];
    const plans = ["兵粮寸断", "横征暴敛", "窃玉偷香"];
    giveJinnang(e, 0, [...attacks, "火烧连营", ...plans]);
    const stone = { type: "useJinnang", cardId: "投石" } as const;
    expect(e.submitCommand(stone)).toBeUndefined();
    expect(e.submitCommand({ ...stone, cancel: true })).toBeUndefined();
    for (const id of attacks) play(e, id, 1);

    expect(e.jinnangDiscard).toEqual(attacks);
    expect(e.turnPhase).toBe("AwaitingJinnang");
    const choices = e.choicesFor();
    for (const id of plans)
      expect(choices.find((option) => option.id === id)).toMatchObject({
        available: true,
        cardTags: ["谋"],
      });
    expect(choices.find(({ id }) => id === "火烧连营")).toMatchObject({
      available: false,
      reason: "本回合已打出 3 张「攻」锦囊",
    });
    e.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
    expect(e.log.at(-1)?.warning).toEqual({ kind: "commandGuard", code: "jinnangUnavailable" });
    expect(e.pendingJinnang).toBeNull();

    play(e, "兵粮寸断", 1);
    e.resolveJinnang("横征暴敛");
    play(e, "窃玉偷香", 1);
    expect(e.attackJinnangPlayed).toBe(3);
    expect(e.activePlayer.jinnangHand).toEqual(["火烧连营"]);
    expect(e.turnPhase).toBe("Roll");
  });

  it("被识破的「攻」锦囊占用次数，存档恢复后保留次数，额外回合重新计算", () => {
    const e = makeEngine();
    armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    grantProperty(e, 1, e.board.at(1).propertyId, 1);
    giveJinnang(e, 0, ["投石", "投石", "投石", "火烧连营", "挟天子以令诸侯"]);
    setJinnangPiles(e, ["急行令"], []);
    play(e, "投石", 1);
    play(e, "投石", 1);
    giveJinnang(e, 1, ["识破诡计"]);
    play(e, "投石", 1);
    expect(e.turnPhase).toBe("AwaitingReaction");

    const restored = makeEngine();
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
    restored.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });
    expect(restored.gameEvents.some(({ kind }) => kind === "jinnangVoided")).toBe(true);
    expect(restored.choicesFor().find(({ id }) => id === "火烧连营")?.available).toBe(false);

    restored.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" });
    armPhase(restored, { turnPhase: "AwaitingDecision" });
    restored.submitCommand({ type: "endDecision" });

    expect(restored.activeIndex).toBe(0);
    expect(restored.turnPhase).toBe("AwaitingJinnang");
    expect(restored.choicesFor().find(({ id }) => id === "火烧连营")?.available).toBe(true);
  });

  it("异类标签同回合可用，横征后还能使用随机应变", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.gainSkill(e.activeIndex, "zhijin");
    armJinnang(e, ["横征暴敛", "随机应变"]);
    e.resolveJinnang("横征暴敛");
    expect(e.turnPhase).toBe("AwaitingJinnang");
    expect(e.choicesFor().find((o) => o.id === "随机应变")?.available).toBe(true);
    e.resolveJinnang("随机应变");
    expect(e.turnPhase).toBe("AwaitingSkillSwap");
    e.submitCommand({ type: "resolveSkillSwap", action: "keep" });
    expect(e.turnPhase).toBe("Roll");
    expect(e.jinnangDiscard).toEqual(["横征暴敛", "随机应变"]);
  });

  it("bot 在锦囊相位对策略不济的牌恒今不用(不掷骰,手牌原样)", () => {
    const e = makeEngine(42);
    finishSetup(e);
    const hand = ["军情密探"]; // 策略:手牌 ≥2 才用 → 今不用
    armJinnang(e, hand);
    const deckBefore = e.jinnangDeckCount;
    botAct(e);
    expect(e.turnPhase).toBe("Roll");
    expect(e.activePlayer.jinnangHand).toEqual(hand); // 牌仍在手(bot 没花)
    expect(e.jinnangDeckCount).toBe(deckBefore);
  });

  it("submitCommand 走 useJinnang 等价直调;非相位用牌被拒", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.submitCommand({ type: "useJinnang", cardId: null });
    expect(e.turnPhase).toBe("Roll");
    // 非相位用牌只返回公开理由，不消耗手牌。
    const handBefore = e.players[1].jinnangHand.length;
    expect(e.submitCommand({ type: "useJinnang", cardId: "随机应变" })).toBe(
      "阶段不符（需要 AwaitingJinnang，当前 Roll）",
    );
    expect(e.players[1].jinnangHand.length).toBe(handBefore); // 未消耗
  });
});

import {
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";

// ──────────────────────────── 目标段与指向他人(T3)────────────────────────────
describe("锦囊目标段(T3)", () => {
  it("投石对指定敌城扣 3 点防御值，记入伤害排行并发 15 两即时奖励", () => {
    const e = makeEngine();
    const city = e.board.at(4);
    armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(e, 0, ["投石"]);
    expect(e.choicesFor().find((option) => option.id === "投石")?.available).toBe(false);
    grantProperty(e, 1, city.propertyId, 1);
    const cash = e.players[0].cash;

    e.resolveJinnang("投石");
    e.resolveJinnang("投石", [city.index]);

    expect(e.players[1].properties).toMatchObject([
      {
        propertyId: city.propertyId,
        defense: 37,
        burning: null,
        damageRanking: [{ seat: 0, damage: 3 }],
      },
    ]);
    expect(e.players[0].cash).toBe(cash + 15);
    expect(e.players[0].jinnangHand).toEqual([]);
  });

  it("兵粮寸断不能指定自己，作罢保留牌，唯一对手中计后同名牌不可用", () => {
    const e = makeEngine(42);
    finishSetup(e);
    const target = 1 - e.activeIndex;
    armJinnang(e, ["兵粮寸断", "兵粮寸断", "急行令"]);
    e.resolveJinnang("兵粮寸断"); // 选牌 → 入目标段
    expect(e.turnPhase).toBe("AwaitingJinnang");
    expect(e.pendingJinnang).toMatchObject({ cardId: "兵粮寸断" });
    const targets = e.choicesFor().filter((o) => o.targetSeat != null);
    expect(targets.filter((o) => o.available).map((o) => o.targetSeat)).toEqual([target]);
    e.resolveJinnang("兵粮寸断", [e.activeIndex]);
    expect(e.log.at(-1)?.warning).toEqual({ kind: "commandGuard", code: "targetUnavailable" });
    // 作罢:牌保留,回卡牌段(牌仍可用 → 停留相位)
    e.resolveJinnang("兵粮寸断", undefined, true);
    expect(e.pendingJinnang).toBeNull();
    expect(e.activePlayer.jinnangHand).toContain("兵粮寸断");
    expect(e.turnPhase).toBe("AwaitingJinnang");
    e.resolveJinnang("兵粮寸断");
    e.resolveJinnang("兵粮寸断", [target]);
    expect(e.players[target].skipNextDraw).toBe(true);
    expect(e.choicesFor().find((o) => o.id === "兵粮寸断")).toMatchObject({
      available: false,
      reason: "没有可指定的对手",
    });
    e.resolveJinnang("兵粮寸断");
    expect(e.log.at(-1)?.warning).toEqual({ kind: "commandGuard", code: "jinnangUnavailable" });
    expect(e.pendingJinnang).toBeNull();
    e.resolveJinnang("急行令");
    expect(e.turnPhase).toBe("Roll");
    expect(e.activePlayer.jinnangHand).toEqual(["兵粮寸断"]);
  });

  it("窃玉偷香:无珍宝灰置;有珍宝 → 随机夺一张(骰驱)", () => {
    const e = makeEngine(42, [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
      { name: "C", isBot: false, guohao: "吴" },
    ]);
    finishSetup(e);
    e.resolveJinnang(null);
    const userSeat = e.players.indexOf(e.activePlayer);
    const victimSeat = userSeat === 0 ? 1 : 0;
    const thirdSeat = [0, 1, 2].find((i) => i !== userSeat && i !== victimSeat)!;
    const victim = e.players[victimSeat];
    // 卡级预检(#477):需一名有珍宝对手,牌才可用——第三席挂一件保牌可用,目标段灰置才可达
    e.players[thirdSeat].treasures.push({ id: "t0", name: "夜明珠", level: 1 });
    armJinnang(e, ["窃玉偷香"]);
    e.resolveJinnang("窃玉偷香");
    expect(e.choicesFor().find((o) => o.targetSeat === victimSeat)?.available).toBe(false);
    expect(e.choicesFor().find((o) => o.targetSeat === victimSeat)?.reason).toBe("无珍宝");
    expect(e.choicesFor().find((o) => o.targetSeat === thirdSeat)?.available).toBe(true);
    victim.treasures.push(
      { id: "t1", name: "和氏璧", level: 3 },
      { id: "t2", name: "随侯珠", level: 2 },
    );
    expect(e.choicesFor().find((o) => o.targetSeat === victimSeat)?.available).toBe(true);
    e.resolveJinnang("窃玉偷香", [victimSeat]);
    expect(e.activePlayer.treasures.length).toBe(1);
    expect(victim.treasures.length).toBe(1);
  });

  it("火烧连营拒绝第 4 格后，仍可从第 3 格己城起火，跨首尾烧到第 5 格", () => {
    const e = makeEngine(42);
    armPhase(e, { phase: "Playing", activeIndex: 0 });
    placePlayer(e, 0, 20);
    const city = (i: number) => e.board.at(i).propertyId;
    grantProperty(e, 0, city(23), 1);
    grantProperty(e, 1, city(0), 1);
    grantProperty(e, 1, city(1), 1);
    armJinnang(e, ["火烧连营"]);
    const command = { type: "useJinnang", cardId: "火烧连营" } as const;
    expect(e.submitCommand(command)).toBeUndefined();
    const opts = e.choicesFor().filter((o) => o.targetTileIndex != null);
    expect(opts.map((o) => o.targetTileIndex)).toEqual([17, 18, 19, 20, 21, 22, 23]);
    expect(e.submitCommand({ ...command, targets: [0] })).toBe("所选目标不可用");
    expect(e.activePlayer.jinnangHand).toEqual(["火烧连营"]);
    expect(e.attackJinnangPlayed).toBe(0);
    expect(e.submitCommand({ ...command, targets: [23] })).toBeUndefined();
    expect(e.gameEvents.filter(({ kind }) => kind === "propertyDamaged")).toMatchObject([
      { propertyId: city(23), defense: 37, burning: { marks: 3 } },
      { propertyId: city(0), defense: 37, burning: { marks: 3 } },
      { propertyId: city(1), defense: 37, burning: { marks: 3 } },
    ]);
  });

  it("无主城作火源，前方 1、2 格有主城各受 3 点火焰伤害并燃烧", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null);
    const victimSeat = e.players.indexOf(e.activePlayer) === 0 ? 1 : 0;
    const victim = e.players[victimSeat];
    const centerTile = e.board.tiles.find(
      (t) => t.propertyId && e.findOwner(t.propertyId) == null,
    )!;
    placePlayer(e, e.activeIndex, centerTile.index);
    const at = (off: number) => e.board.at((centerTile.index + off) % e.board.count);
    // 前方 1、2 格清走既有持仓(选都落点不确定),种 victim 的 3 级城（满防 20）
    for (const off of [1, 2]) {
      const pid = at(off).propertyId!;
      for (const p of e.players) p.properties = p.properties.filter((h) => h.propertyId !== pid);
      grantProperty(e, victimSeat, pid, 3);
    }
    const n1 = victim.properties.find((h) => h.propertyId === at(1).propertyId)!;
    const n2 = victim.properties.find((h) => h.propertyId === at(2).propertyId)!;
    armJinnang(e, ["火烧连营"]);
    beginGameEventBatch(e);
    e.resolveJinnang("火烧连营");
    e.resolveJinnang("火烧连营", [centerTile.index]); // 城指向:提交目标城 tileIndex
    expect(e.findOwner(centerTile.propertyId!)).toBeNull();
    for (const city of [n1, n2]) {
      expect(city).toMatchObject({
        defense: 17,
        burning: { sourceSeat: e.activeIndex, marks: 3 },
      });
    }
    // 战报逐城一行(来源段「使用锦囊【火烧连营】」):无主中心免于火焰行 + 两行受击果
    const fireLines = e.log.filter((l) => l.detail.includes("jinnangFireWall"));
    expect(fireLines.length).toBe(3);
    expect(e.log.some((l) => l.brief.includes(`「${centerTile.name}」无主,免于火焰`))).toBe(true);
    expect(e.log.filter((l) => l.brief.includes(`「${at(1).name}」防御值降至 17`)).length).toBe(1);
    expect(e.log.filter((l) => l.brief.includes(`「${at(2).name}」防御值降至 17`)).length).toBe(1);
  });

  it("火烧连营攻陷 1 级非都城，原城主仍持有防御打空的都城", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null);
    const victimSeat = e.players.indexOf(e.activePlayer) === 0 ? 1 : 0;
    const victim = e.players[victimSeat];
    placePlayer(e, e.activeIndex, victim.capitalIndex);
    const capId = e.board.at(victim.capitalIndex).propertyId!;
    // 火源=受害者都城(打空前最后一点:防御 1);前方 1 格=1 级非都城(防御 1,烧毁失城);
    // 前方 2 格清成无主(免于火焰,不扰时机断言)
    setDefense(e, victimSeat, capId, 1);
    const at = (off: number) => e.board.at((victim.capitalIndex + off) % e.board.count);
    const loseTile = at(1);
    for (const p of e.players)
      p.properties = p.properties.filter(
        (h) => h.propertyId !== loseTile.propertyId && h.propertyId !== at(2).propertyId,
      );
    grantProperty(e, victimSeat, loseTile.propertyId!, 1); // 1 级满防 40
    setDefense(e, victimSeat, loseTile.propertyId!, 1);
    armJinnang(e, ["火烧连营"]);
    const entries = recordMomentCtx(e);
    e.resolveJinnang("火烧连营");
    e.resolveJinnang("火烧连营", [victim.capitalIndex]);
    const attacker = e.activePlayer;
    expect(e.findOwner(loseTile.propertyId!)).toBe(attacker);
    expect(attacker.properties.find((h) => h.propertyId === loseTile.propertyId)).toMatchObject({
      level: 1,
      defense: 40,
      damageRanking: [],
    });
    expect(victim.properties.some((h) => h.propertyId === loseTile.propertyId)).toBe(false);
    expect(e.gameEvents.filter(({ kind }) => kind === "assetTransferred")).toMatchObject([
      {
        seat: victimSeat,
        propertyId: loseTile.propertyId,
        toSeat: e.activeIndex,
        holding: { level: 1, defense: 40 },
        conquest: "fireWall",
      },
    ]);
    // 都城打空即停(absorbed):持仓恒在、防御 0
    expect(e.findOwner(capId)).toBe(victim);
    expect(victim.properties.find((h) => h.propertyId === capId)).toMatchObject({
      level: 1,
      defense: 0,
    });
    // 时机按果择一逐城派:恰一条 PropertyLost(1 级非都城),无 PropertyDemolished(absorbed 不派)
    expect(entries.filter((x) => x.moment === "PropertyLost").map((x) => x.ctx)).toEqual([
      { subject: victimSeat, propertyId: loseTile.propertyId, tileIndex: loseTile.index },
    ]);
    expect(entries.some((x) => x.moment === "PropertyDemolished")).toBe(false);
    expect(
      e.log.some((l) => l.brief.includes(`失「${loseTile.name}」,城归${attacker.guohao}`)),
    ).toBe(true);
    expect(
      e.log.some((l) => l.brief.includes(`「${at(0).name}」防御值打空，都城仍由原城主持有`)),
    ).toBe(true);
  });

  it("溅射果分(#1389):都城可降(demolished,PropertyDemolished 派,降级回满新等级);己城照烧", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const victimSeat = userSeat === 0 ? 1 : 0;
    const victim = e.players[victimSeat];
    placePlayer(e, e.activeIndex, victim.capitalIndex);
    const capId = e.board.at(victim.capitalIndex).propertyId!;
    grantProperty(e, victimSeat, capId, 3); // 都城 3 级（满防 20）——都城可降不可失(#226)
    setDefense(e, victimSeat, capId, 1); // 再挨 1 点即归零降级
    // 己城照烧:火源旁种使用者一座 2 级城(前方 1 格),同样挨烧
    const ownTile = e.board.at((victim.capitalIndex + 1) % e.board.count);
    for (const p of e.players)
      p.properties = p.properties.filter((h) => h.propertyId !== ownTile.propertyId);
    grantProperty(e, userSeat, ownTile.propertyId!, 2); // 满防 30
    const entries = recordMomentCtx(e);
    armJinnang(e, ["火烧连营"]);
    e.resolveJinnang("火烧连营");
    e.resolveJinnang("火烧连营", [victim.capitalIndex]);
    // 都城降至 2 级，回满 30 点防御
    expect(victim.properties.find((h) => h.propertyId === capId)).toMatchObject({
      level: 2,
      defense: 30,
    });
    // 己城照烧，防御 30→27
    expect(user.properties.find((h) => h.propertyId === ownTile.propertyId)).toMatchObject({
      level: 2,
      defense: 27,
    });
    // 恰一条 PropertyDemolished(都城);己城纯扣防 absorbed 不派
    expect(entries.filter((x) => x.moment === "PropertyDemolished").map((x) => x.ctx)).toEqual([
      { subject: victimSeat, propertyId: capId, tileIndex: victim.capitalIndex },
    ]);
    expect(
      e.log.some((l) =>
        l.brief.includes(`「${e.board.at(victim.capitalIndex).name}」城防降为 2 级`),
      ),
    ).toBe(true);
    expect(e.log.some((l) => l.brief.includes(`「${ownTile.name}」防御值降至 27`))).toBe(true);
  });

  it("横征暴敛:全体域无目标段直接执行;上限=现金", () => {
    const e = makeEngine(42, [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
      { name: "C", isBot: false, guohao: "吴" },
    ]);
    finishSetup(e);
    e.resolveJinnang(null);
    armJinnang(e, ["横征暴敛"]);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const others = [0, 1, 2].filter((i) => i !== userSeat);
    const [poor, rich] = others;
    setCash(e, poor, 8);
    setCash(e, rich, 80);
    for (const seat of others) giveJinnang(e, seat, []);
    const before = user.cash;
    e.resolveJinnang("横征暴敛"); // 无目标段:一次提交即执行
    expect(e.pendingJinnang).toBeNull();
    expect(e.players[poor].cash).toBe(0);
    expect(e.players[rich].cash).toBe(60);
    expect(user.cash).toBe(before + 28);
  });

  it("横征暴敛实收 0 两时不触发渔翁得利", () => {
    const e = makeEngine();
    finishSetup(e);
    armJinnang(e, ["横征暴敛"]);
    const owner = e.activeIndex;
    const other = 1 - owner;
    giveJinnang(e, other, []);
    setCash(e, other, 0);
    e.gainSkill(owner, "yuli");
    const before = e.players[owner].cash;

    e.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });

    expect(e.players[owner].cash).toBe(before);
  });

  it("兵粮寸断选目标时牌位随快照往返", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null);
    armJinnang(e, ["兵粮寸断"]);
    e.resolveJinnang("兵粮寸断");
    const e2 = makeEngine(1);
    e2.restoreFromSnapshot(e.snapshot());
    expect(e2.pendingJinnang).toEqual(e.pendingJinnang);
  });
});

describe("锦囊目标与牌位校验", () => {
  it("兵粮寸断拒绝错牌位和无效目标，取消保留原牌序", () => {
    const seats = ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
    const e = makeEngine(7, seats);
    const hand = ["兵粮寸断", "火烧连营", "兵粮寸断"];
    armPhase(e, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 1, hand);
    const right = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 2 } as const;
    const left = { ...right, handIndex: 0 };
    e.submitCommand({ ...right, handIndex: 1 });
    expect(e.log.at(-1)?.warning).toEqual({ kind: "commandGuard", code: "jinnangUnavailable" });
    expect(e.pendingJinnang).toBeNull();
    e.submitCommand({ ...right, targets: [0, 2] });
    expect(e.log.at(-1)?.warning).toEqual({ kind: "commandGuard", code: "targetStepMismatch" });
    expect(e.pendingJinnang).toBeNull();

    e.submitCommand(right);
    for (const cmd of [
      { ...left, cancel: true },
      { ...left, targets: [2] },
      { ...right, targets: [2, 2] },
      { ...right, targets: [0, 1, 2] },
    ]) {
      e.submitCommand(cmd);
      expect(e.log.at(-1)?.warning).toEqual({ kind: "commandGuard", code: "targetStepMismatch" });
      expect(e.pendingJinnang).toEqual({ cardId: right.cardId, handIndex: 2 });
    }
    expect(e.submitCommand({ ...right, targets: [99] })).toBe("所选目标不可用");
    expect(e.log.at(-1)?.warning).toEqual({ kind: "commandGuard", code: "targetUnavailable" });
    e.submitCommand({ ...right, cancel: true });
    expect(e.pendingJinnang).toBeNull();
    expect(e.players[1].jinnangHand).toEqual(hand);
    expect(e.jinnangDiscard).toEqual([]);
  });

  it("只携牌名的调用续用存档中的牌位，恢复拒绝错误或缺失的牌位", () => {
    const seats = ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false }));
    const e = makeEngine(7, seats);
    armPhase(e, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 1, ["火烧连营", "兵粮寸断", "随机应变", "兵粮寸断"]);
    const right = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 3 } as const;
    e.submitCommand(right);
    const saved = JSON.parse(JSON.stringify(e.snapshot()));
    const restored = makeEngine(7, seats);
    restored.restoreFromSnapshot(saved);
    restored.resolveJinnang("兵粮寸断", [2]);
    expect(restored.players[1].jinnangHand).toEqual(["火烧连营", "兵粮寸断", "随机应变"]);

    const invalid = makeEngine(7, seats);
    saved.pendingJinnang.handIndex = 0;
    expect(() => invalid.restoreFromSnapshot(saved)).toThrow("缺有效牌位");
    delete saved.pendingJinnang.handIndex;
    expect(() => invalid.restoreFromSnapshot(saved)).toThrow("缺有效牌位");
  });

  it("火烧连营从第 2 格波及第 4 格的零防御都城，整段免伤仍可用", () => {
    const e = makeEngine(42);
    finishSetup(e);
    const capital = e.players[1].capitalIndex;
    setDefense(e, 1, e.board.at(capital).propertyId, 0);
    placePlayer(e, 0, e.board.at(capital - 4).index);
    armJinnang(e, ["火烧连营"]);
    const command = { type: "useJinnang", cardId: "火烧连营" } as const;
    expect(e.submitCommand(command)).toBeUndefined();
    expect(
      e.submitCommand({ ...command, targets: [e.board.at(capital - 2).index] }),
    ).toBeUndefined();
    expect(e.gameEvents.find(({ kind }) => kind === "jinnangAnnounced")).toMatchObject({
      targetTiles: [],
    });
  });

  it("两人局窃玉偷香灰置「无珍宝」(对手无珍宝,#477)", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null);
    armJinnang(e, ["窃玉偷香"]);
    const opt = e.choicesFor().find((o) => o.id === "窃玉偷香");
    expect(opt?.available).toBe(false);
    expect(opt?.reason).toBe("无珍宝");
  });
});

describe("军情密探", () => {
  it("生效产出 peekApplied(窥方/被窥者+手牌内容随事件走);无任何持续窗口", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null);
    armJinnang(e, ["军情密探"]);
    const targetHand = [...e.players[1].jinnangHand];
    e.resolveJinnang("军情密探");
    e.resolveJinnang("军情密探", [1]);
    // 事件=窥探的唯一载体(viewer 凭事件得一次阅览权):真生效才产出,手牌快照随行;
    // cardId=所因锦囊(#1067:UI 题名按目录回查,载荷带牌 id)
    const ev = e.gameEvents.find((x) => x.kind === "peekApplied");
    expect(ev).toMatchObject({
      kind: "peekApplied",
      seat: 0,
      viewerSeat: 0,
      targetSeat: 1,
      cardId: "军情密探",
      hand: targetHand,
    });
    // 即时一次性:窥探无任何客户端/快照状态(引擎账本已删,快照零字段)
    expect(Object.hasOwn(e.snapshot(), "jinnangPeeks")).toBe(false);
  });

  it("PeekApplied 时机同址派发(subject=使用者,targetSeat=被窥者);战报公开不泄牌名", () => {
    const e = makeEngine(42);
    finishSetup(e);
    e.resolveJinnang(null);
    armJinnang(e, ["军情密探"]);
    const entries = recordMomentCtx(e);
    e.resolveJinnang("军情密探");
    e.resolveJinnang("军情密探", [1]);
    expect(entries.filter((x) => x.moment === "PeekApplied").map((x) => x.ctx)).toEqual([
      { subject: 0, targetSeat: 1 },
    ]);
    expect(e.log.some((l) => l.brief.includes("窥探 蜀 的锦囊"))).toBe(true);
    expect(e.log.some((l) => l.brief.includes("至下回合"))).toBe(false); // 时窗口径随 #575 删除
  });

  it.each(["看空", "被识破"])("%s不补牌，不占用首次看到手牌的机会", (result) => {
    const game = makeEngine(
      42,
      ["魏", "蜀", "吴"].map((name) => ({ name, isBot: false })),
    );
    armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(game, 0, ["军情密探", "军情密探"]);
    giveJinnang(game, 1, result === "被识破" ? ["识破诡计", "布防"] : []);
    giveJinnang(game, 2, ["冲车"]);
    setJinnangPiles(game, ["寻宝"], []);
    play(game, "军情密探", 1);
    if (result === "被识破") {
      expect(
        game.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" }),
      ).toBeUndefined();
      expect(game.gameEvents.some((event) => event.kind === "peekApplied")).toBe(false);
      expect(game.jinnangDiscard).toContain("识破诡计");
    } else {
      expect(game.gameEvents.find((event) => event.kind === "peekApplied")?.hand).toEqual([]);
    }
    expect(game.activePlayer.jinnangHand).toEqual(["军情密探"]);
    play(game, "军情密探", 2);
    expect(game.activePlayer.jinnangHand).toEqual(["寻宝"]);
  });

  it("净化和军情密探各补一次，恢复后同回合再次窥探不补，留到额外回合则补", () => {
    const game = makeEngine();
    armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    grantProperty(game, 1, game.board.at(2).propertyId, 1);
    placePlayer(game, 0, 2);
    giveJinnang(game, 0, ["火烧连营", "净化", "军情密探", "挟天子以令诸侯"]);
    giveJinnang(game, 1, ["冲车"]);
    setJinnangPiles(game, ["布防", "急行令", "投石", "军情密探", "寻宝"], []);
    play(game, "火烧连营", 2);
    play(game, "净化", 2);
    play(game, "军情密探", 1);
    expect(game.activePlayer.jinnangHand).toEqual(["挟天子以令诸侯", "寻宝", "军情密探"]);

    const restored = makeEngine();
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
    play(restored, "军情密探", 1);
    expect(restored.gameEvents.find((event) => event.kind === "peekApplied")?.hand).toEqual([
      "冲车",
    ]);
    expect(restored.activePlayer.jinnangHand).toEqual(["挟天子以令诸侯", "寻宝"]);

    expect(game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
    game.endTurn();
    expect(game.activeIndex).toBe(0);
    play(game, "军情密探", 1);
    expect(game.activePlayer.jinnangHand).toEqual(["寻宝", "投石", "急行令", "布防"]);
  });
});

// ─────────────────────────── 破产清手(#198)───────────────────────────
describe("破产清手(#198):手牌入弃牌堆，总张数守恒", () => {
  it("破产 → 手牌清入弃牌堆;牌库+弃牌+在世者手牌守恒", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const p = e.activePlayer;
    setCash(e, e.activeIndex, 0);
    const card = e.jinnangDeck.at(-1)!;
    e.drawJinnang(e.activeIndex, 1);
    const total = () => ({
      deck: e.jinnangDeck.length,
      discard: e.jinnangDiscard.length,
      hands: e.players.filter((x) => !x.isBankrupt).reduce((s, x) => s + x.jinnangHand.length, 0),
    });
    const before = total();
    e.payOrLiquidate(p, null, 200); // 欠 200,现金 0 → 清算挂债
    e.declareBankruptcy();
    expect(p.isBankrupt).toBe(true);
    expect(p.jinnangHand).toEqual([]);
    expect(p.jinnangHandCount).toBe(0);
    expect(e.jinnangDiscard).toContain(card);
    const after = total();
    expect(after.deck + after.discard + after.hands).toBe(
      before.deck + before.discard + before.hands,
    );
  });
});
