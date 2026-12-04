// 技能书全链(#1146,spec #1144 拆票 B/五)引擎单测:
//  ① 求贤令开启招募，满编时可求书。
//  ② 用书学技:出牌阶段命令,三态校验(0 名拒绝/1 名直学/多名按槽位序)、池序入槽、
//     lastFired 照新授技同款(不落键)、用后书消耗、skillLearned 事件。
//  ③ 同构:学技后的技能与招贤所得技同槽同账,时机派发/冷却零第二套。
//  ④ 快照:书实例(kind/skillId)随快照往返保真(新增字段允许,存量字段零删改)。
//  ⑤ bot 贪心:出牌阶段扫描珍宝位,可用书即用,多名同池按槽位序取首,零新随机。
import { describe, it, expect, afterEach } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig, TurnPhase } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { loadMap } from "@dafung/core/engine/board-loader";
import { HEROES } from "@dafung/core/engine/heroes";
import { HERO_CAPACITY } from "@dafung/core/engine/constants";
import { isSkillBook, makeSkillBook, SKILL_BOOK_ID_PREFIX } from "@dafung/core/engine/treasures";
import { armHero, sweepTestHeroes, testEngine } from "@dafung/core/engine/testing";
import { armPhase, giveJinnang, grantProperty } from "@dafung/core/engine/planter";
import { botAct } from "@dafung/core/engine/bot";

// ── fixture 图:20 城全城池(招贤城 + 填充城;同 city-event.test 制式)──
function cityTile(i: number, name: string, extra: Record<string, unknown> = {}) {
  return {
    id: `tile-${i}`,
    name,
    pos: [i * 200, 0],
    group: "a",
    tier: "县",
    price: 1200,
    buildCost: 600,
    valueByLevel: [720, 1080, 1440, 1800],
    tradeAdd: [100, 200, 300, 600],
    tradeMult: [2, 3, 4, 5],
    ...extra,
  };
}

const FULL_TILES = [
  cityTile(0, "陈留"),
  cityTile(1, "招贤城", { event: "hero" }),
  ...Array.from({ length: 18 }, (_, i) => cityTile(2 + i, `填城${i + 1}`)),
];

function fixtureData(tiles: object[]) {
  return {
    version: 1,
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
    maxLevel: 4,
    resupply: 1000,
    tiles: tiles.map((t) => ({ ...t })),
  };
}

const MAP = loadMap(fixtureData(FULL_TILES));

const SEATS: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: false, guohao: "蜀" },
];

function makeEngine(seed = 7): GameEngine {
  const cfg: EngineConfig = {
    seats: SEATS,
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  };
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), cfg);
}

function finishSetup(e: GameEngine) {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 50) {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) break;
    if (e.players[idx].isBot) {
      e.aiSetupStep();
      continue;
    }
    e.pickCapital(idx, e.offeredCapitals[0]!);
  }
}

/** 麾下摆满(真将占位,占招贤池;skillIds 显式给定保确定性)。 */
function fillRoster(e: GameEngine, seat: number): void {
  const p = e.players[seat]!;
  for (let i = 0; i < HERO_CAPACITY; i++) {
    armHero(e, p, HEROES[i]!, [HEROES[i]!.skillPool[0]!]);
  }
}

/** 把一本书放进玩家珍宝位(布场直写;形状=makeSkillBook 单源产出)。 */
function armBook(e: GameEngine, seat: number, skillId: string): void {
  e.players[seat]!.treasures.push(makeSkillBook(skillId));
}

afterEach(() => sweepTestHeroes());

describe("招募求书", () => {
  it("求贤令在满编时仍可求一册技能书", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const user = e.activePlayer;
    fillRoster(e, e.activeIndex);
    const cash0 = user.cash;
    giveJinnang(e, e.activeIndex, ["求贤令", "横征暴敛"]);
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    e.resolveJinnang("求贤令");
    expect(e.turnPhase).toBe("AwaitingHeroPick");
    expect(e.offeredHeroes).toEqual([]);
    expect(user.treasures.filter(isSkillBook)).toHaveLength(0);
    e.resolveHeroPick({ action: "seekBook" });
    expect(user.heroes.length).toBe(HERO_CAPACITY);
    expect(user.cash).toBe(cash0);
    expect(user.treasures.filter(isSkillBook)).toHaveLength(1);
    expect(e.turnPhase).toBe("AwaitingJinnang");
  });
});

// ────────────────────────── 用书学技:命令与校验 ──────────────────────────
describe("用书学技(#1146 命令面)", () => {
  it("1 名可学:直接习得——池序入槽、lastFired 不落键(照新授技同款)、书消耗、skillLearned 事件", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armHero(e, me, HEROES[0]!, [HEROES[0]!.skillPool[0]!]); // 周瑜:槽内已有 英姿(#1390 换血后池[0])
    e.recruitedHeroIds.add(HEROES[0]!.id);
    const slot = me.heroes[0]!;
    armBook(e, 0, "huogong"); // 火攻书:周瑜池含 huogong 且未习得(池序 英姿→火攻,插末)
    e.turnPhase = "AwaitingJinnang";
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "huogong", slot.heroId);
    expect(slot.skillIds).toEqual(
      HEROES[0]!.skillPool.filter((id) => id === "huogong" || slot.skillIds.includes(id)),
    );
    expect(slot.skillIds).toContain("huogong");
    expect(slot.lastFired["huogong"]).toBeUndefined(); // 无冷却负债(照新授技同款)
    expect(me.treasures.some((t) => t.id === SKILL_BOOK_ID_PREFIX + "huogong")).toBe(false); // 用后书消耗
    const ev = e.snapshot().events.find((x) => x.kind === "skillLearned");
    expect(ev).toMatchObject({
      kind: "skillLearned",
      seat: 0,
      heroId: slot.heroId,
      skillId: "huogong",
      treasureId: SKILL_BOOK_ID_PREFIX + "huogong",
    });
    expect(testEngine(e).logText()).toMatch(/习得/); // 战报 category:"skill"
  });

  it("池序插入:习得技按名将池声明序落位,不追加尾部", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    // 周瑜池 [英姿,火攻](#1390 换血):已有 火攻,习得 英姿 → 槽序 [英姿,火攻]
    armHero(e, me, HEROES[0]!, ["huogong"]);
    e.recruitedHeroIds.add(HEROES[0]!.id);
    const slot = me.heroes[0]!;
    armBook(e, 0, "yingzi");
    e.turnPhase = "AwaitingJinnang";
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "yingzi", slot.heroId);
    expect(slot.skillIds).toEqual(["yingzi", "huogong"]);
  });

  it("0 名可学(全池已习得):引擎拒绝、书保留=纯交易物", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armHero(e, me, HEROES[0]!, [...HEROES[0]!.skillPool]); // 整池已授
    e.recruitedHeroIds.add(HEROES[0]!.id);
    armBook(e, 0, HEROES[0]!.skillPool[0]!);
    e.turnPhase = "AwaitingJinnang";
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + HEROES[0]!.skillPool[0]!, me.heroes[0]!.heroId);
    expect(me.treasures.some(isSkillBook)).toBe(true); // 书保留(纯交易物)
    expect(e.snapshot().events.some((x) => x.kind === "skillLearned")).toBe(false);
  });

  it("0 名可学(麾下无将/无匹配将):引擎拒绝、书保留", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armBook(e, 0, "jixing");
    e.turnPhase = "AwaitingJinnang";
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "jixing", "zhouyu"); // 无将:拒绝
    expect(me.treasures.some(isSkillBook)).toBe(true);
    // 有将但池不含此技:同样拒绝
    armHero(e, me, HEROES[1]!, [HEROES[1]!.skillPool[0]!]); // 曹丕(池无 jixing)
    e.recruitedHeroIds.add(HEROES[1]!.id);
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "jixing", me.heroes[0]!.heroId);
    expect(me.treasures.some(isSkillBook)).toBe(true);
    expect(me.heroes[0]!.skillIds).not.toContain("jixing");
  });

  it("非出牌阶段:引擎拒绝(assertPhase);目标段子状态内:跨子状态误用拒绝", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armHero(e, me, HEROES[0]!, [HEROES[0]!.skillPool[0]!]);
    e.recruitedHeroIds.add(HEROES[0]!.id);
    armBook(e, 0, "leigu");
    e.turnPhase = "Roll"; // finishSetup 首手即出牌窗(开局发牌可出),显式摆 Roll 验相位闸
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "leigu", me.heroes[0]!.heroId);
    expect(me.treasures.some(isSkillBook)).toBe(true); // 未消耗
    e.turnPhase = "AwaitingJinnang";
    giveJinnang(e, e.activeIndex, ["军情密探"]);
    e.resolveJinnang("军情密探");
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "leigu", me.heroes[0]!.heroId);
    expect(me.treasures.some(isSkillBook)).toBe(true); // 跨子状态误用拒绝
  });

  it("同构:学得的技与招贤所得技同槽同账——时机派发照常击发、冷却记本槽", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armHero(e, me, HEROES[2]!, ["leigu"]); // 张星彩:只授擂鼓(#1390 后周瑜池无时机技,载体随池)
    e.recruitedHeroIds.add(HEROES[2]!.id);
    armBook(e, 0, "zhijin");
    e.turnPhase = "AwaitingJinnang";
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "zhijin", me.heroes[0]!.heroId);
    expect(me.heroes[0]!.skillIds).toContain("zhijin");
    // 时机派发:DieRolled 击发学得的掷金(掷 6 +20),冷却账记本槽
    e.dispatchMoment("DieRolled", { subject: 0, die: 6 });
    const ev = e.snapshot().events.find((x) => x.kind === "skillFired");
    expect(ev).toMatchObject({
      kind: "skillFired",
      heroId: me.heroes[0]!.heroId,
      skillId: "zhijin",
    });
    expect(me.heroes[0]!.lastFired["zhijin"]).toBeDefined();
  });

  it("出牌阶段可用:用书后窗口收口走 settleJinnangExit——学得的主动技即战力,窗不误收", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armHero(e, me, HEROES[0]!, []); // 周瑜:空槽起步(两书全可学,判据纯净)
    e.recruitedHeroIds.add(HEROES[0]!.id);
    armBook(e, 0, "huogong");
    armBook(e, 0, "yingzi");
    me.jinnangHand = []; // 清开局手牌:书=可用项唯一来源(判据纯净)
    me.jinnangHandCount = 0;
    // 布一座射程内的他人 Lv>0 城:学得的火攻(城目标域)即刻就绪需有合法目标,
    // 否则窗口按「无可烧之城」收卷、断言不达
    const otherSeat = (e.players.indexOf(me) + 1) % e.players.length;
    const spare = e.board.tiles.find(
      (t) =>
        t.event == null &&
        t.propertyId != null &&
        e.board.distance(me.position, t.index) <= 5 &&
        e.findOwner(t.propertyId) == null,
    );
    if (spare == null) throw new Error("测试布场:射程内无空闲普通城");
    grantProperty(e, otherSeat, spare.propertyId!, 2);
    e.turnPhase = "AwaitingJinnang";
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "huogong", me.heroes[0]!.heroId);
    expect(e.turnPhase).toBe("AwaitingJinnang"); // 尚有英姿书可用,窗口停留
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "yingzi", me.heroes[0]!.heroId);
    // 书尽但学得的火攻是主动技,照新授技同款即刻就绪——窗口停留是同构的正确结果
    expect(e.turnPhase).toBe("AwaitingJinnang");
    e.resolveJinnang(null); // 今不用 → 收卷
    expect<TurnPhase>(e.turnPhase).toBe("Roll");
  });

  it("出牌阶段可用:书尽且无其他可用项(纯被动书)→ 收卷进 Roll", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armHero(e, me, HEROES[1]!, ["fangzhu"]); // 曹丕:池全被动(放逐/行殇,#1378 池换血)
    e.recruitedHeroIds.add(HEROES[1]!.id);
    armBook(e, 0, "fangzhu");
    armBook(e, 0, "xingshang");
    me.jinnangHand = [];
    me.jinnangHandCount = 0;
    e.turnPhase = "AwaitingJinnang";
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "fangzhu", me.heroes[0]!.heroId);
    expect(e.turnPhase).toBe("AwaitingJinnang"); // 尚有行殇书
    e.resolveBookSkill(SKILL_BOOK_ID_PREFIX + "xingshang", me.heroes[0]!.heroId);
    expect<TurnPhase>(e.turnPhase).toBe("Roll"); // 书尽且被动技不入窗 → 收卷
  });
});

// ────────────────────────── 快照保真 ──────────────────────────
describe("技能书快照(#1146 新增字段零删改)", () => {
  it("书实例 kind/skillId 随快照往返保真;普通珍宝与存量形状零变", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armBook(e, 0, "jixing");
    me.treasures.push({ ...e.treasureDeck[0]! }); // 普通珍宝对照
    const mirror = makeEngine(7);
    mirror.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
    const [book, plain] = mirror.activePlayer.treasures;
    expect(isSkillBook(book!)).toBe(true);
    expect(book!.skillId).toBe("jixing");
    expect(book!.name).toBe("技能书·疾行");
    expect(plain!.kind).toBeUndefined(); // 普通珍宝无 kind(存量形状零变)
    expect(plain!.skillId).toBeUndefined();
  });
});

// ────────────────────────── bot 贪心 ──────────────────────────
describe("bot 用书(#1146 可用即用、槽位序取首)", () => {
  it("出牌阶段扫描珍宝位:可用书即用,多名同池按槽位序取首,零新随机", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    // 两名池含 huogong 的将(周瑜/诸葛亮,#1390 换血后共享主动技唯火攻),槽位序 0=周瑜先入麾下
    armHero(e, me, HEROES[0]!, ["yingzi"]);
    armHero(e, me, HEROES[4]!, []);
    for (const h of [HEROES[0]!, HEROES[4]!]) e.recruitedHeroIds.add(h.id);
    armBook(e, 0, "huogong");
    e.turnPhase = "AwaitingJinnang";
    botAct(e);
    expect(me.heroes[0]!.skillIds).toContain("huogong"); // 槽位序 0(周瑜)习得
    expect(me.heroes[1]!.skillIds).not.toContain("huogong");
    expect(me.treasures.some(isSkillBook)).toBe(false); // 书已消耗
  });

  it("无可学书时 bot 照常收卷(不卖书权衡:破产变卖路零特判)", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const me = e.activePlayer;
    armBook(e, 0, "jixing"); // 无将:书不可用
    me.jinnangHand = []; // 清开局手牌:免开局牌路(如求贤令送将)反转「无可学」前提
    me.jinnangHandCount = 0;
    e.turnPhase = "AwaitingJinnang";
    botAct(e);
    expect<TurnPhase>(e.turnPhase).toBe("Roll"); // 收卷,书保留
    expect(e.activePlayer.treasures.some(isSkillBook)).toBe(true);
  });
});
