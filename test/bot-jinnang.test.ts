// 锦囊 bot 策略单测(#148/T6):策略表逐牌「用/不用 + 目标选择」、
// 策略决策不掷骰。代打行为单源(#580):托管/接管代驾与 bot 同走 botAct 裸调,
// 无独立口径,本套件的策略断言即代打口径。
// 缝约定同 test/jinnang.test.ts
// (makeEngine/finishSetup/armJinnang 模式复制,不 import 测试文件;只测引擎公共面
// + bot 纯决策出口 jinnangIntent——连环计/军情密探结算未接入,端到端到不了)。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice, type Dice } from "@dafung/core/engine/dice";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";
import { botAct, jinnangIntent } from "@dafung/core/engine/bot";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
  setStamina,
} from "@dafung/core/engine/planter";

const MAP = loadMap(guanzhongData);

const SEATS2: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: true },
];
const SEATS3: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: true },
  { name: "C", isBot: true },
];

function makeEngine(seed = 42, seats: SeatConfig[] = SEATS2) {
  const cfg: EngineConfig = {
    seats,
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  };
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), cfg);
}

/** 驱动选都到完成(人类选第一个空城,bot 自动)= finishSetup 真实路径。 */
function finishSetup(e: GameEngine) {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 50) {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) break;
    if (e.players[idx].isBot) {
      e.aiSetupStep();
    } else {
      const capIdx = e.firstAvailableCapitalIndex();
      if (capIdx < 0) break;
      e.pickCapital(idx, capIdx);
    }
  }
}

/** 完成开局，将待测的出牌者置于座位 0。 */
function prepared(seed?: number, seats?: SeatConfig[]) {
  const e = makeEngine(seed, seats);
  finishSetup(e);
  if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
  armPhase(e, { activeIndex: 0 });
  return e;
}

/** 把引擎摆到「当前玩家持 cards、停在锦囊相位」的测试态(同 test/jinnang.test.ts 口径,
 *  含 #281 反应窗隔离:清走他座反应牌,反应窗回路在 reaction-window.test 专项布置)。 */
function armJinnang(e: GameEngine, cards: string[]) {
  const p = e.activePlayer;
  p.jinnangHand = [...cards];
  p.jinnangHandCount = cards.length;
  e.turnPhase = "AwaitingJinnang";
  for (const other of e.players) {
    if (other === p) continue;
    other.jinnangHand = other.jinnangHand.filter((id) => id !== "识破诡计" && id !== "半路杀出");
    other.jinnangHandCount = other.jinnangHand.length;
  }
  return p;
}

/** 骰子替身:nextFloat 恒返回 float 并计数(dice 字段 readonly 只挡编译,测试注入走断言)。 */
function stubDice(e: GameEngine, float = 0.99) {
  let calls = 0;
  const dice: Dice = {
    roll: () => {
      throw new Error("测试路径不应 roll");
    },
    rollDie: () => {
      throw new Error("测试路径不应 rollDie");
    },
    nextFloat: () => {
      calls++;
      return float;
    },
    getRngState: () => 0,
    setRngState: () => {},
  };
  (e as unknown as { dice: Dice }).dice = dice;
  return { calls: () => calls };
}

describe("锦囊 bot 策略(#148)", () => {
  it("电脑用冲车攻陷两格内的敌城，棋子靠近的城主仍受城格距离限制", () => {
    const e = makeEngine();
    const near = e.board.at(14);
    const far = e.board.at(13);
    armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 1 });
    placePlayer(e, 1, 16);
    placePlayer(e, 0, 16);
    giveJinnang(e, 1, ["冲车"]);
    grantProperty(e, 0, near.propertyId, 1);
    setDefense(e, 0, near.propertyId, 5);
    grantProperty(e, 0, far.propertyId, 3);
    setDefense(e, 0, far.propertyId, 5);

    botAct(e);

    expect(e.findOwner(near.propertyId)?.id).toBe(e.players[1].id);
    expect(e.players[1].properties).toMatchObject([
      { propertyId: near.propertyId, defense: 40, damageRanking: [] },
    ]);
    expect(e.players[0].properties).toMatchObject([{ propertyId: far.propertyId, defense: 5 }]);
    expect(e.players[1].jinnangHand).toEqual([]);
  });

  it("电脑打出急行令，军粮恢复满体后保留另一张军粮", () => {
    const e = makeEngine();
    armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 1 });
    giveJinnang(e, 1, ["军粮", "军粮", "急行令"]);
    setStamina(e, 1, 90);

    botAct(e);

    expect(e.players[1]).toMatchObject({ stamina: 100, jinnangHand: ["军粮"] });
    expect(e.jinnangDiscard).toEqual(["军粮", "急行令"]);
    expect(e.turnPhase).toBe("Roll");
  });

  it("横征暴敛:可用即用,无目标段直接执行,收卷进 Roll", () => {
    const e = prepared();
    const user = armJinnang(e, ["横征暴敛"]);
    e.players[1].cash = 550;
    const before = user.cash;
    const deckBefore = e.jinnangDeckCount;
    botAct(e);
    expect(e.players[1].cash).toBe(350); // 各缴 200
    expect(user.cash).toBe(before + 200);
    expect(user.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");
    expect(e.jinnangDeckCount).toBe(deckBefore); // 用牌不抽牌
  });

  it("求贤令:可用即用(得将或折现)", () => {
    const e = prepared();
    const user = armJinnang(e, ["求贤令"]);
    const cashBefore = user.cash;
    botAct(e);
    if (user.heroes.length === 1) {
      expect(user.cash).toBe(cashBefore);
    } else {
      expect(user.cash).toBe(cashBefore + 300); // 满编/名将已尽折现
    }
    expect(user.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");
  });

  it("bot 与托管共用的出牌逻辑可连续打出两张同标签锦囊", () => {
    const e = prepared();
    const user = armJinnang(e, ["横征暴敛", "横征暴敛"]);
    const target = e.players.find((p) => p !== user)!;
    target.cash = 500;
    botAct(e);
    expect(user.jinnangHand).toEqual([]);
    expect(e.jinnangDiscard).toEqual(["横征暴敛", "横征暴敛"]);
    expect(target.cash).toBe(100);
    expect(e.turnPhase).toBe("Roll");
  });

  it("缓兵之计:仅对当前身价领先者;自己是领先者则今不用", () => {
    // 对手领先(netWorth=现金)→ 用在其身
    const e = prepared();
    e.players[1].cash = e.players[0].cash + 500;
    const user = armJinnang(e, ["缓兵之计"]);
    botAct(e);
    expect(e.players[1].skipTurns).toBe(1);
    expect(user.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");

    // 自己领先 → 无的放矢,今不用
    const e2 = prepared();
    e2.players[0].cash = e2.players[1].cash + 500;
    const user2 = armJinnang(e2, ["缓兵之计"]);
    botAct(e2);
    expect(e2.players[1].skipTurns).toBe(0);
    expect(user2.jinnangHand).toEqual(["缓兵之计"]);
    expect(e2.turnPhase).toBe("Roll");
  });

  it("缓兵之计:自己是领先者则今不用(目标段不可达,牌退回手)", () => {
    // 自己领先 → 无的放矢,今不用
    const e2 = prepared();
    e2.players[0].cash = e2.players[1].cash + 500;
    const user2 = armJinnang(e2, ["缓兵之计"]);
    botAct(e2);
    expect(e2.players[1].skipTurns).toBe(0);
    expect(user2.jinnangHand).toEqual(["缓兵之计"]);
    expect(e2.turnPhase).toBe("Roll");
  });

  it("窃玉偷香:目标=珍宝最多者(并列取座位序小);执行夺一张", () => {
    const e = prepared(42, SEATS3);
    const user = e.players[0];
    e.players[1].treasures.push({ id: "t1", name: "和氏璧", level: 3 });
    e.players[2].treasures.push(
      { id: "t2", name: "随侯珠", level: 2 },
      { id: "t3", name: "良玉", level: 1 },
    );
    expect(jinnangIntent(e, "窃玉偷香").targets).toEqual([2, 1]); // 2 件 > 1 件
    e.players[1].treasures.push({ id: "t4", name: "夜光璧", level: 2 }); // 2=2 并列 → 座位序小在前
    expect(jinnangIntent(e, "窃玉偷香").targets).toEqual([1, 2]);
    armJinnang(e, ["窃玉偷香"]);
    botAct(e);
    expect(user.treasures.length).toBe(1); // 夺得一张
    expect(e.players[1].treasures.length).toBe(1); // 目标 2→1
    expect(e.players[2].treasures.length).toBe(2); // 非目标原样
    expect(e.turnPhase).toBe("Roll");
  });

  it("火烧连营(#1389 溅射化):中心=有效命中最多→受击等级和最高→tileIndex 小;无主中心可当锚;无有效命中则不出", () => {
    const e = prepared(42, SEATS3);
    e.activeIndex = 0; // 钉决策者=seat 0(bot 打分排除自城)
    const user = e.players[0];
    // 三都城防御打空=火焰免疫(#1386):命中面只看种植的受击城,开局都城不掺打分
    for (let seat = 0; seat < 3; seat++) {
      const capId = e.board.at(e.players[seat].capitalIndex).propertyId!;
      setDefense(e, seat, capId, 0);
    }
    const n = e.board.count;
    const at = (i: number) => e.board.at(((i % n) + n) % n);
    const freeSet = new Set(
      e.board.tiles
        .filter((t) => t.propertyId && e.findOwner(t.propertyId) == null)
        .map((t) => t.index),
    );
    const isFree = (i: number) => freeSet.has(((i % n) + n) % n);
    // 中心 A:连续三格无主,前方 1、2 格种 seat1 的 Lv3 城(2 命中,等级和 6;无主中心=锚)
    const centerA = e.board.tiles
      .map((t) => t.index)
      .find((i) => isFree(i) && isFree(i + 1) && isFree(i + 2))!;
    for (const off of [1, 2]) grantProperty(e, 1, at(centerA + off).propertyId!, 3); // 满防 20
    // 中心 B/C:各前方 1 格一座城(1 命中)——C 的城等级更高(等级和序在 B 前)
    const far = e.board.tiles
      .map((t) => t.index)
      .filter((i) => isFree(i) && isFree(i + 1) && Math.abs(i - centerA) > 4);
    const centerC = far[0]!;
    const centerB = far.find((i) => Math.abs(i - centerC) > 4)!;
    grantProperty(e, 2, at(centerC + 1).propertyId!, 3);
    grantProperty(e, 1, at(centerB + 1).propertyId!, 2);
    const intent = jinnangIntent(e, "火烧连营");
    expect(intent.use).toBe(true);
    expect(intent.targets![0]).toBe(centerA); // 命中数最多(2 > 1)
    // 同 1 命中的中心:受击等级和 2(C 族)全排在等级和 1(B 族)之前
    expect(intent.targets!.indexOf(centerC)).toBeLessThan(intent.targets!.indexOf(centerB));
    // 端到端:bot 择中心 A 出牌,两座受击城各扣防(等级不动),牌耗收卷
    armJinnang(e, ["火烧连营"]);
    botAct(e);
    expect(
      e.players[1].properties.find((h) => h.propertyId === at(centerA + 1).propertyId),
    ).toMatchObject({ level: 3, defense: 12 });
    expect(
      e.players[1].properties.find((h) => h.propertyId === at(centerA + 2).propertyId),
    ).toMatchObject({ level: 3, defense: 12 });
    expect(user.jinnangHand).toEqual([]);
    expect(e.turnPhase).toBe("Roll");

    // 无有效命中(溅射全为无主/免疫)则不出:全场有主城=三都城,防御全打空=免疫
    const e2 = prepared(42, SEATS3);
    for (let seat = 0; seat < 3; seat++) {
      const capId = e2.board.at(e2.players[seat].capitalIndex).propertyId!;
      setDefense(e2, seat, capId, 0); // 1 级都城打空=火焰免疫(#1386)
    }
    expect(jinnangIntent(e2, "火烧连营")).toEqual({ use: false, targets: [] });
  });

  it("连环计:次富者现金低于败者赔款或可用目标 <2 → 不用;达标则两挑现金最高两人", () => {
    const e = prepared(42, SEATS3);
    e.players[0].cash = 1000;
    e.players[1].cash = 900;
    const duelEffect = jinnangCardOf("连环计").effect;
    if (duelEffect.kind !== "duel") throw new Error("连环计数据 bug"); // 收窄取赔款线
    const pays = duelEffect.loserPaysUser; // 门槛对表(#299)
    e.players[2].cash = pays - 50;
    expect(jinnangIntent(e, "连环计")).toEqual({ use: false, targets: [1, 2] }); // 次富低于赔款线
    e.players[2].cash = pays + 50;
    expect(jinnangIntent(e, "连环计")).toEqual({ use: true, targets: [1, 2] }); // 现金最高两人相咬
    // 可用目标 <2:对手甲破产出局 → 不用,偏好只剩对手乙(#281:免战庇护已随牌退役)
    e.players[1].isBankrupt = true;
    expect(jinnangIntent(e, "连环计").use).toBe(false);
    expect(jinnangIntent(e, "连环计").targets).toEqual([2]);
  });

  it("军情密探:自己手牌 ≥2 才用(bot 拿信息无用)", () => {
    const e = prepared(42, SEATS3);
    armJinnang(e, ["军情密探"]);
    expect(jinnangIntent(e, "军情密探").use).toBe(false); // 手牌 1
    e.activePlayer.jinnangHand = ["军情密探", "求贤令"];
    e.activePlayer.jinnangHandCount = 2;
    expect(jinnangIntent(e, "军情密探").use).toBe(true); // 手牌 2
    // 钉死并列:现金最高者不随选都建城费(都城候选池扩容后座位间差值漂移)漂移
    e.players[1].cash = 1000;
    e.players[2].cash = 1000;
    expect(jinnangIntent(e, "军情密探").targets![0]).toBe(1); // 并列取座位序小
  });

  it("连环计/军情密探已 live(T4):策略面达标端到端会用出(牌入弃堆)", () => {
    const e = prepared(42, SEATS3);
    e.players[0].cash = 1000;
    e.players[1].cash = 900;
    e.players[2].cash = 900; // 连环计策略面达标、密探手牌 2
    const user = armJinnang(e, ["连环计", "军情密探"]);
    botAct(e);
    // 谋名额一张/回合:先出的那张消耗,另一张留手;两者都符合各自策略面
    const used = ["连环计", "军情密探"].filter((c) => !user.jinnangHand.includes(c));
    expect(used.length).toBe(1);
    expect(e.jinnangDiscard).toContain(used[0]);
    // 效果留痕(#575):窥探=peekApplied 事件、连环计=duel 战报,二者取其一
    expect(
      e.gameEvents.filter((x) => x.kind === "peekApplied").length +
        (e.log.some((l) => l.detail.includes("duel")) ? 1 : 0),
    ).toBeGreaterThanOrEqual(1);
    expect(["Roll", "AwaitingJinnang"]).toContain(e.turnPhase);
  });

  it("策略决策不掷骰:各场景 nextFloat 零调用、牌库计数不变", () => {
    const scenario = (arm: (e: GameEngine) => void, tweak?: (e: GameEngine) => void) => {
      const x = prepared();
      tweak?.(x);
      arm(x);
      const deckBefore = x.jinnangDeckCount;
      const d = stubDice(x, 0.99);
      botAct(x);
      return { calls: d.calls(), deckDelta: x.jinnangDeckCount - deckBefore, phase: x.turnPhase };
    };
    // 横征暴敛(可用即用,执行无骰)
    expect(
      scenario(
        (x) => armJinnang(x, ["横征暴敛"]),
        (x) => {
          x.players[1].cash = 300;
        },
      ),
    ).toEqual({ calls: 0, deckDelta: 0, phase: "Roll" });
    // 缓兵之计(对手领先,目标段两步推进)
    expect(
      scenario(
        (x) => armJinnang(x, ["缓兵之计"]),
        (x) => {
          x.players[1].cash += 500;
        },
      ),
    ).toEqual({ calls: 0, deckDelta: 0, phase: "Roll" });
    // 唯反应牌(#281):不参评出牌阶段,恒今不用
    expect(scenario((x) => armJinnang(x, ["识破诡计"]))).toEqual({
      calls: 0,
      deckDelta: 0,
      phase: "Roll",
    });
    // 灰置牌(连环计)今不用
    expect(scenario((x) => armJinnang(x, ["连环计"]))).toEqual({
      calls: 0,
      deckDelta: 0,
      phase: "Roll",
    });
  });
});
