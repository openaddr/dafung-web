// 反应窗全回路单测(#281,ADR-0017):整张识破/反识破/同窗座次/
// 拦停与放行/bot 即席代答口径/越权拒绝/快照往返/出牌指示线留痕。
// 缝约定同 test/jinnang.test.ts:只测引擎公共面(构造/公共方法/snapshot/log/presentation)。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice, type Dice } from "@dafung/core/engine/dice";
import { beginGameEventBatch, type GameEvent } from "@dafung/core/engine/game-events";
import type { TurnPhase } from "@dafung/core/engine/authority";
import { REACTION_WINDOW_MS } from "@dafung/core/engine/constants";
import { botReactionDecision } from "@dafung/core/engine/bot";
import type { JinnangReactionView } from "@dafung/core/engine/reaction-window";
import { projectGameLog, redactEvents } from "@dafung/core/room/seat-projection";
import {
  armPhase,
  armReaction,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setStamina,
} from "@dafung/core/engine/planter";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";

const MAP = loadMap(guanzhongData);
// 半路杀出走廊(关中环位):起点街亭 P14 → 途经咸阳 P15(城主城)→ 落点凉州 P16
const AT = (pid: string) => MAP.board.tiles.find((t) => t.propertyId === pid)!.index;
const START = AT("prop-jieting");
const PASSED = AT("prop-xianyang");
const LAND = AT("prop-liangzhou");

const SEATS2: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: false, guohao: "蜀" },
];
const SEATS3: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: false, guohao: "蜀" },
  { name: "C", isBot: false, guohao: "吴" },
];

function makeEngine(seed = 42, seats: SeatConfig[] = SEATS2): GameEngine {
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
    if (e.players[idx].isBot) e.aiSetupStep();
    else e.pickCapital(idx, e.firstAvailableCapitalIndex());
  }
}

/** 开好局并清掉开局锦囊卷轴,返回可测态。 */
function prepared(seed?: number, seats?: SeatConfig[]) {
  const e = makeEngine(seed, seats);
  finishSetup(e);
  if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
  return e;
}

function setHand(e: GameEngine, seat: number, cards: string[]) {
  const p = e.players[seat];
  p.jinnangHand = [...cards];
  p.jinnangHandCount = cards.length;
}

/** 给活跃座位发牌并摆进锦囊相位(resolveJinnang 的前置态;同 jinnang.test armJinnang 口径)。 */
function armUser(e: GameEngine, seat: number, cards: string[]) {
  setHand(e, seat, cards);
  e.turnPhase = "AwaitingJinnang";
}

/** 骰子替身:rollDie 按脚本出点、roll 出固定骰面、nextFloat 恒 0.99(dice 字段 readonly
 *  只挡编译,测试注入走断言,同 test/bot-jinnang.test.ts stubDice 口径)。 */
function scriptDice(e: GameEngine, opts: { die?: number; rollDies?: number[] }) {
  let di = 0;
  const dice: Dice = {
    roll: () => ({ die: opts.die ?? 1 }),
    rollDie: () => opts.rollDies?.[di++] ?? 1,
    nextFloat: () => 0.99,
    getRngState: () => 0,
    setRngState: () => {},
  };
  (e as unknown as { dice: Dice }).dice = dice;
}

/** 给 seat 一座非都城房产(拦检/火烧布场),capitalIndex 挪出路径格。 */
function grantCity(e: GameEngine, seat: number, propertyId: string) {
  e.players[seat].properties.push({
    burning: null,
    damageRanking: [],
    propertyId,
    group: "a",
    level: 3,
    maxLevel: 4,
    defense: 20,
  });
}

/** 拼点结算事件速读(#636):当前批内 duelResolved(断言前自行 beginGameEventBatch 划批)。 */
const duelEventsOf = (e: GameEngine) =>
  e
    .snapshot()
    .events.filter(
      (ev): ev is Extract<GameEvent, { kind: "duelResolved" }> => ev.kind === "duelResolved",
    );

/** 测试预期当前挂起的是识破窗,窄化返回公告载荷(窄化失败=测试预期落空,红出来)。 */
function jinnangView(e: GameEngine) {
  const v = e.pendingReaction?.view;
  if (!v || v.kind !== "jinnang") throw new Error("测试预期识破窗挂起,实际无窗/非识破窗");
  return v;
}

/** 布场:行人(active)摆到赤壁,城主持武昌城,掷 2 点途经武昌、落江夏(ADR-0027 环位
 *  30→31→32)。路径格上的既有持仓清走(选都落点不确定)、都城挪到长安/辽东,
 *  避免必停/途经都城干扰。返回(引擎,行人座,城主座,城主)。 */
function marchUp(opts: { ownerCards: string[]; ownerTreasure?: boolean; ownerBot?: boolean }) {
  const e = prepared();
  const mover = e.activePlayer;
  const moverSeat = e.players.indexOf(mover);
  const ownerSeat = moverSeat === 0 ? 1 : 0;
  const owner = e.players[ownerSeat];
  const pathProps = ["prop-jieting", "prop-xianyang", "prop-liangzhou"];
  for (const p of e.players) {
    p.properties = p.properties.filter((h) => !pathProps.includes(h.propertyId));
  }
  mover.position = START;
  mover.capitalIndex = AT("prop-changan"); // 都城挪出路径
  owner.capitalIndex = AT("prop-liaodong");
  if (opts.ownerBot) owner.isBot = true; // bot 城主:开窗即席代答(ADR-0017 §3)
  grantCity(e, ownerSeat, "prop-xianyang"); // 格 15 咸阳,城主城
  setHand(e, ownerSeat, opts.ownerCards);
  if (opts.ownerTreasure) owner.treasures.push({ id: "t1", name: "和氏璧", level: 3 });
  e.turnPhase = "Roll";
  scriptDice(e, { die: 2 });
  return { e, mover, moverSeat, ownerSeat, owner };
}

describe("识破诡计(JinnangAnnounced 反应窗)", () => {
  it.each([
    ["投石只扣两点时，电脑保留识破", 40, false, false],
    ["投石将攻陷时，城主用识破取消城损", 2, true, false],
    ["出牌者反识破后，投石恢复攻陷城池", 2, true, true],
  ] as const)("%s", (_name, defense, use, restore) => {
    const e = makeEngine(42, SEATS3);
    const city = e.board.at(4);
    armPhase(e, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
    giveJinnang(e, 0, restore ? ["投石", "识破诡计"] : ["投石"]);
    giveJinnang(e, 1, ["识破诡计"]);
    giveJinnang(e, 2, ["识破诡计"]);
    grantProperty(e, 1, city.propertyId, 1);
    setDefense(e, 1, city.propertyId, defense);
    beginGameEventBatch(e);

    e.resolveJinnang("投石");
    e.resolveJinnang("投石", [city.index]);

    expect(e.pendingReaction?.view).toMatchObject({
      targets: { kind: "city", ids: [city.index] },
      queriedBySeat: [1],
    });
    const reply = botReactionDecision(e, 1);
    expect(reply.use).toBe(use);
    e.respondReaction(1, reply.use, reply.cardId, reply.handIndex);
    if (restore) {
      expect(e.pendingReaction?.view).toMatchObject({
        targets: { kind: "city", ids: [city.index] },
        queriedBySeat: [0],
      });
      e.respondReaction(0, true, "识破诡计", 0);
    }

    expect(e.findOwner(city.propertyId)?.id).toBe(e.players[restore ? 0 : 1].id);
    expect(e.gameEvents.some((event) => event.kind === "propertyDamaged")).toBe(!use || restore);
    expect(e.players[2].jinnangHand).toEqual(["识破诡计"]);
  });

  it.each([
    ["军情密探", "peekApplied"],
    ["急行令", "jinnangAnnounced"],
  ] as const)("无关座位持有识破时，%s 直接结算", (cardId, effect) => {
    const e = prepared(42, SEATS3);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 0, [cardId]);
    giveJinnang(e, 1, []);
    giveJinnang(e, 2, ["识破诡计"]);
    beginGameEventBatch(e);

    e.resolveJinnang(cardId);
    if (cardId === "军情密探") e.resolveJinnang(cardId, [1]);

    expect(e.pendingReaction).toBeNull();
    const kinds = e.snapshot().events.map((event) => event.kind);
    expect(kinds).toContain(effect);
    expect(kinds).not.toContain("reactionOpened");
    if (cardId === "急行令") expect(e.turnPhase).toBe("Roll");
    expect(e.players[2].jinnangHand).toEqual(["识破诡计"]);
  });

  /** 火烧连营打向 victim 都城的布场(#1389 城指向):都城 Lv3(满防 20),前方 1、2 格
   *  清成无主，实际受击范围仅都城。 */
  function burnCapitalUp(seats = SEATS2) {
    const e = prepared(42, seats);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const victimSeat = userSeat === 0 ? 1 : 0;
    const victim = e.players[victimSeat];
    const capId = e.board.at(victim.capitalIndex)?.propertyId;
    victim.properties = [
      {
        burning: null,
        damageRanking: [],
        propertyId: capId!,
        group: "a",
        level: 3,
        maxLevel: 4,
        defense: 20,
      },
    ];
    for (const off of [1, 2]) {
      const t = e.board.at((victim.capitalIndex + off) % e.board.count);
      for (const p of e.players)
        p.properties = p.properties.filter((h) => h.propertyId !== t.propertyId);
    }
    return { e, user, userSeat, victimSeat, victim, capTile: victim.capitalIndex };
  }

  it("火烧连营被识破后城防不变，两张已打出的锦囊都扣除", () => {
    const { e, user, userSeat, victimSeat, victim, capTile } = burnCapitalUp(SEATS3);
    const observerSeat = e.players.findIndex((_, seat) => seat !== userSeat && seat !== victimSeat);
    armUser(e, userSeat, ["火烧连营"]);
    setHand(e, victimSeat, ["识破诡计"]);
    giveJinnang(e, observerSeat, ["识破诡计"]);
    e.resolveJinnang("火烧连营"); // 入目标段
    e.resolveJinnang("火烧连营", [capTile]); // 城指向:提交目标城 tileIndex(#1389)
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(e.pendingReaction?.view).toEqual({
      kind: "jinnang",
      cardId: "火烧连营",
      userSeat,
      targets: { kind: "city", ids: [capTile] },
      queriedBySeat: [victimSeat],
      windowMs: 30_000, // 权威开窗时长随 view 走
    });
    expect(e.pendingReaction!.seq).toBeGreaterThan(0); // #284:窗实例号单调分配
    expect(victim.properties[0].level).toBe(3); // 挂起中未结算
    expect(e.respondReaction(observerSeat, true, "识破诡计", 0)).toContain("非本窗被询问者");
    e.respondReaction(victimSeat, true, "识破诡计");
    // 识破生效，城池不受本次锦囊影响。
    expect(e.pendingReaction).toBeNull();
    expect(victim.properties[0].level).toBe(3); // 城防原样
    expect(victim.properties[0].defense).toBe(20);
    expect(user.jinnangHand).toEqual([]); // 火烧连营已扣除
    expect(victim.jinnangHand).toEqual([]); // 识破诡计已耗
    expect(e.players[observerSeat].jinnangHand).toEqual(["识破诡计"]);
    expect(e.jinnangDiscard).toContain("火烧连营");
    expect(e.jinnangDiscard).toContain("识破诡计");
    expect(e.turnPhase).toBe("Roll"); // 出牌阶段收卷
    expect(e.log.some((l) => l.detail.includes("reactionCounter"))).toBe(true);
  });

  it("不用/无人识破:锦囊照常结算(火焰伤害扣防,等级不动)", () => {
    const { e, victimSeat, victim, capTile } = burnCapitalUp();
    armUser(e, e.players.indexOf(e.activePlayer), ["火烧连营"]);
    setHand(e, victimSeat, ["识破诡计"]);
    e.resolveJinnang("火烧连营");
    e.resolveJinnang("火烧连营", [capTile]);
    e.respondReaction(victimSeat, false); // 不用(超时代发的同款命令)
    expect(victim.properties[0].defense).toBe(17);
    expect(victim.properties[0].level).toBe(3); // 防御未归零,等级不动
    expect(victim.jinnangHand).toEqual(["识破诡计"]); // 没用牌,仍在手
    expect(e.turnPhase).toBe("Roll");
  });

  it("一张识破取消横征暴敛所有收支，未被询问的座位也免征", () => {
    const e = prepared(42, SEATS3);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const others = [0, 1, 2].filter((i) => i !== userSeat);
    armUser(e, userSeat, ["横征暴敛"]);
    const [responder, observer] = others;
    setHand(e, responder, ["识破诡计"]);
    setHand(e, observer, []);
    for (const seat of others) e.players[seat].cash = 500;
    e.resolveJinnang("横征暴敛"); // 全体域:宣布即入窗
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect([...jinnangView(e).targets.ids].sort()).toEqual([...others].sort());
    const userCashBefore = user.cash;
    e.respondReaction(responder, true, "识破诡计");
    expect(e.pendingReaction).toBeNull();
    for (const seat of others) expect(e.players[seat].cash).toBe(500);
    expect(user.cash).toBe(userCashBefore); // 征不到银(无进账)
    expect(e.turnPhase).toBe("Roll");
  });

  it("横征暴敛同窗两席用牌时按座次扣牌，链环无人反识破后整张失效", () => {
    const e = prepared(42, SEATS3);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const others = [0, 1, 2].filter((i) => i !== userSeat);
    const [low, high] = others; // 座位序 low < high
    armUser(e, userSeat, ["横征暴敛"]);
    setHand(e, low, ["识破诡计"]);
    setHand(e, high, ["识破诡计"]);
    e.players[low].cash = 500;
    e.players[high].cash = 500;
    e.resolveJinnang("横征暴敛");
    // 高席先提交，座次在前的低席实际出牌。
    e.respondReaction(high, true, "识破诡计");
    e.respondReaction(low, true, "识破诡计");
    expect(e.pendingReaction).toBeNull();
    expect(e.players[low].cash).toBe(500);
    expect(e.players[high].cash).toBe(500);
    expect(e.players[low].jinnangHand).toEqual([]); // 生效者耗牌
    expect(e.players[high].jinnangHand).toEqual(["识破诡计"]); // 被顶替者原样退回
    expect(e.log.some((l) => l.detail.includes("reactionCounterReturn"))).toBe(true);
  });

  it("连环计的两名目标都可识破，座次最先的一张使整计作废", () => {
    const e = prepared(42, SEATS3);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const others = [0, 1, 2].filter((i) => i !== userSeat);
    const [a, b] = others; // a < b
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    giveJinnang(e, userSeat, ["连环计"]);
    giveJinnang(e, a, ["识破诡计"]);
    giveJinnang(e, b, ["识破诡计"]);
    setCash(e, a, 1000);
    setCash(e, b, 1000);
    e.resolveJinnang("连环计");
    e.resolveJinnang("连环计", [a, b]);
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect([...jinnangView(e).targets.ids].sort()).toEqual([a, b].sort());
    e.respondReaction(b, true, "识破诡计");
    e.respondReaction(a, true, "识破诡计");
    expect(e.pendingReaction).toBeNull();
    expect(e.log.some((l) => l.detail.includes("jinnangDuel"))).toBe(false); // 全计作废,拼点未发生
    expect(e.players[a].jinnangHand).toEqual([]); // 座位序第一张生效耗牌
    expect(e.players[b].jinnangHand).toEqual(["识破诡计"]); // 其余退回
    expect(e.jinnangDiscard).toContain("连环计"); // 使用者的计已扣账(被识破也不回手)
    expect(e.turnPhase).toBe("Roll");
  });
});

describe("拼点反应窗", () => {
  it("连环计亮点后只问参与者，两席各用一张后共同判定", () => {
    const e = prepared(42, SEATS3);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 0, ["连环计", "略胜一筹"]);
    giveJinnang(e, 1, ["略胜一筹", "略胜一筹"]);
    giveJinnang(e, 2, ["略胜一筹"]);
    e.gainSkill(2, "yingzi");
    pinDice(e, "duel", [6, 7]);
    e.submitCommand({ type: "useJinnang", cardId: "连环计", handIndex: 0 });
    e.submitCommand({ type: "useJinnang", cardId: "连环计", targets: [1, 2], handIndex: 0 });

    const opening = redactEvents(e.snapshot().events, 0).find(
      (event) => event.kind === "reactionOpened",
    );
    expect(opening?.view).toMatchObject({
      kind: "pindian",
      preview: {
        kind: "duel",
        rolls: [
          { seat: 1, roll: 6 },
          { seat: 2, roll: 7 },
        ],
      },
      queriedBySeat: [-1, -1],
    });
    expect(projectGameLog(e.log).at(-1)?.detail).toContain("queriedCount=2");
    expect(e.respondReaction(0, true, "略胜一筹", 0)).toContain("非本窗被询问者");
    const stamina = e.players[1].stamina;
    e.respondReaction(1, true, "略胜一筹", 1);
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(e.players[1].stamina).toBe(stamina);
    expect(e.respondReaction(1, true, "略胜一筹", 0)).toContain("已应答");
    e.submitCommand({
      type: "respondReaction",
      seat: 2,
      use: true,
      cardId: "略胜一筹",
      handIndex: 0,
    });

    expect(duelEventsOf(e)).toMatchObject([
      {
        sides: [
          { seat: 1, roll: 6, bonus: 1 },
          { seat: 2, roll: 7, bonus: 1 },
        ],
        winnerSeat: 2,
      },
    ]);
    const closing = redactEvents(e.snapshot().events, 1).find(
      (event) => event.kind === "reactionAnswered",
    );
    expect(closing?.spentCards).toEqual([
      { seat: 1, cardId: "略胜一筹", handIndex: 1 },
      { seat: 2, cardId: "略胜一筹" },
    ]);
    expect(e.players[1].stamina).toBeLessThan(stamina);
    expect(e.players.map((player) => player.jinnangHand)).toEqual([["略胜一筹"], ["略胜一筹"], []]);
    expect(e.turnPhase).toBe("Roll");
  });

  it("寻宝挂起后恢复快照，六点加一取得七级珍宝并回到出牌", () => {
    const e = prepared();
    const seat = e.activeIndex;
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    giveJinnang(e, seat, ["寻宝", "略胜一筹", "急行令"]);
    e.dice.setRngState(45);
    e.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 });

    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(e.activePlayer.treasures).toEqual([]);
    expect(e.pendingReaction?.view).toMatchObject({
      kind: "pindian",
      preview: {
        kind: "treasure",
        rolls: [{ seat, roll: 6 }],
        treasure: { id: "seal-1", level: 7 },
      },
    });
    const restored = makeEngine();
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(e.snapshot())));
    restored.submitCommand({
      type: "respondReaction",
      seat,
      use: true,
      cardId: "略胜一筹",
      handIndex: 0,
    });

    expect(restored.activePlayer.treasures.map((treasure) => treasure.id)).toEqual(["seal-1"]);
    expect(
      restored.snapshot().events.find((event) => event.kind === "treasureExplored"),
    ).toMatchObject({
      outcome: { kind: "gained", die: 6, bonus: 1 },
    });
    expect(restored.activePlayer.jinnangHand).toEqual(["急行令"]);
    expect(restored.pendingReaction).toBeNull();
    expect(restored.turnPhase).toBe("AwaitingJinnang");
  });
});

describe("反应窗应答与恢复", () => {
  it("respondReaction 越权/重复/错牌/错牌位拒绝,不占应答名额;挂起态随快照往返并续答收窗", () => {
    const e = prepared(42, SEATS3);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const others = [0, 1, 2].filter((i) => i !== userSeat);
    const [x, y] = others;
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    giveJinnang(e, userSeat, ["横征暴敛"]);
    giveJinnang(e, x, ["识破诡计", "火烧连营"]);
    giveJinnang(e, y, ["识破诡计"]);
    const cash = e.players.map((player) => player.cash);
    e.resolveJinnang("横征暴敛");
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(jinnangView(e).queriedBySeat).toEqual([x, y]);
    expect(e.pendingReaction!.answers).toEqual([]);
    e.respondReaction(userSeat, true, "识破诡计"); // 越权:使用者非被询问者
    expect(e.pendingReaction!.answers).toEqual([]);
    e.respondReaction(x, true, "火烧连营", 1); // 持有的牌不适用本窗
    expect(e.pendingReaction!.answers).toEqual([]);
    e.respondReaction(x, true, "识破诡计", 1); // 持牌位置不符
    expect(e.pendingReaction!.answers).toEqual([]);
    e.respondReaction(x, true, "识破诡计");
    expect(e.pendingReaction!.answers.length).toBe(1);
    e.respondReaction(x, false); // 重复应答:拒绝
    expect(e.pendingReaction!.answers.length).toBe(1);
    expect(e.turnPhase).toBe("AwaitingReaction"); // 窗仍挂起(y 未答)
    // 快照往返:挂起态(公告/应答/续结算载荷)保真
    const snap = e.snapshot();
    const e2 = makeEngine(1, SEATS3); // 恢复引擎座位表须与快照一致
    e2.restoreFromSnapshot(snap);
    expect(e2.turnPhase).toBe("AwaitingReaction");
    expect(e2.pendingReaction).toEqual(e.pendingReaction);
    // 恢复后按座次扣 x 的牌，横征暴敛作废。
    e2.respondReaction(y, true, "识破诡计");
    expect(e2.pendingReaction).toBeNull();
    expect(e2.players[x].jinnangHand).toEqual(["火烧连营"]);
    expect(e2.players[y].jinnangHand).toEqual(["识破诡计"]);
    expect(e2.players.map((player) => player.cash)).toEqual(cash);
  });
});

describe("半路杀出(MarchPassedCity 反应窗)", () => {
  // #1441:守行军挂起载荷经真实 JSON 往返后仍能续走;固定走廊、毫秒级,不比较两份实现。
  it("拦检挂起 JSON 恢复:拒拦后续走原落点,未用牌保留且源局不变", () => {
    const e = prepared();
    const moverSeat = e.activeIndex;
    const ownerSeat = 1 - moverSeat;
    for (const player of e.players)
      expect([START, PASSED, LAND]).not.toContain(player.capitalIndex);
    placePlayer(e, moverSeat, START);
    grantProperty(e, ownerSeat, "prop-xianyang", 3);
    giveJinnang(e, ownerSeat, ["半路杀出"]);
    pinDice(e, "march", [2]);
    e.rollAndMove();
    expect(e.turnPhase).toBe("AwaitingReaction");
    const snapshot = JSON.parse(JSON.stringify(e.snapshot())) as ReturnType<GameEngine["snapshot"]>;
    expect(snapshot).not.toHaveProperty("reaction");
    const restored = makeEngine(123);
    restored.restoreFromSnapshot(snapshot);
    beginGameEventBatch(restored);
    restored.respondReaction(ownerSeat, false);
    expect(restored.pendingReaction).toBeNull();
    expect(restored.players[moverSeat].position).toBe(LAND);
    expect(restored.turnPhase).toBe("AwaitingDecision");
    expect(restored.players[ownerSeat].jinnangHand).toEqual(["半路杀出"]);
    expect(restored.jinnangDiscard).not.toContain("半路杀出");
    expect(
      restored.snapshot().events.filter((event) => event.kind === "marchArrived"),
    ).toMatchObject([{ tileIndex: LAND }]);
    expect(duelEventsOf(restored)).toEqual([]);
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(e.pendingReaction?.view.kind).toBe("march");
    expect(e.players[moverSeat].position).toBe(START);
  });

  it("半路杀出打出后直接拦停，在拦检城照常结算", () => {
    const { e, mover, moverSeat, ownerSeat } = marchUp({
      ownerCards: ["半路杀出"],
      ownerTreasure: true,
    });
    e.rollAndMove();
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(e.pendingReaction?.view).toEqual({
      kind: "march",
      cardId: "半路杀出",
      userSeat: moverSeat,
      ownerSeat,
      tileIndex: PASSED,
      windowMs: 30_000, // 行军途经城池使用同一时长
    });
    expect(mover.position).toBe(START); // 挂起中未落位
    scriptDice(e, { rollDies: [1, 6] }); // 如果再掷骰，城主会输。
    beginGameEventBatch(e); // 批界=拦检结算(事件断言用)
    e.respondReaction(ownerSeat, true, "半路杀出");
    expect(e.pendingReaction).toBeNull();
    expect(mover.position).toBe(PASSED); // 止步拦检城
    expect(e.turnPhase).toBe("AwaitingTreasureOwner"); // 照常落格:城主有珍宝 → 交涉
    expect(e.jinnangDiscard).toContain("半路杀出");
    expect(e.players[ownerSeat].jinnangHand).toEqual([]);
    expect(duelEventsOf(e)).toEqual([]);
    expect(e.gameEvents).toContainEqual(
      expect.objectContaining({
        kind: "marchArrived",
        tileIndex: PASSED,
        interceptedBy: { seat: ownerSeat, cardId: "半路杀出" },
      }),
    );
  });

  it("城主不用:行人照常续走;无牌城主不开窗直接走完", () => {
    const a = marchUp({ ownerCards: ["半路杀出"] });
    a.e.rollAndMove();
    a.e.respondReaction(a.ownerSeat, false);
    expect(a.mover.position).toBe(LAND);
    expect(a.e.jinnangDiscard).not.toContain("半路杀出"); // 不用不耗牌
    expect(a.e.turnPhase).toBe("AwaitingDecision");

    const b = marchUp({ ownerCards: [] }); // 无牌:全程无感(不开窗)
    b.e.rollAndMove();
    expect(b.e.turnPhase).not.toBe("AwaitingReaction");
    expect(b.e.pendingReaction).toBeNull();
    expect(b.mover.position).toBe(LAND);
  });

  it("拦停成功即止:同程多座己城,拦停后后续城不再问(窗只开一次)", () => {
    const { e, mover, ownerSeat } = marchUp({ ownerCards: ["半路杀出"] });
    grantCity(e, ownerSeat, "prop-hefei"); // 落点也是城主城
    e.rollAndMove();
    expect(e.turnPhase).toBe("AwaitingReaction");
    scriptDice(e, { rollDies: [5, 3] });
    e.respondReaction(ownerSeat, true, "半路杀出");
    expect(mover.position).toBe(PASSED); // 止步第一座拦检城
    expect(e.log.filter((l) => l.detail.includes("reactionWindow")).length).toBe(1);
    // 止步落格结算:途经城城主无珍宝 → 无事发生收尾
    expect(e.activePlayer).not.toBe(mover);
  });
});

it.each([
  { route: "原定落点", steps: 1, stop: false, destination: PASSED, payout: 0 },
  { route: "拦停落点", steps: 2, stop: true, destination: PASSED, payout: 0 },
  { route: "拦检后通过", steps: 2, stop: false, destination: LAND, payout: 20 },
])("$route 只在真正离开敌城时结算深沟高垒", ({ steps, stop, destination, payout }) => {
  const { e, mover, ownerSeat, owner } = marchUp({ ownerCards: ["半路杀出"] });
  e.gainSkill(ownerSeat, "shengougolei");
  pinDice(e, "march", [steps]);
  const cash = owner.cash;

  e.rollAndMove();

  if (steps > 1) {
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(owner.cash).toBe(cash);
    pinDice(e, "duel", [6, 1]);
    e.respondReaction(ownerSeat, stop, stop ? "半路杀出" : undefined);
  }
  expect(e.pendingReaction).toBeNull();
  expect(mover.position).toBe(destination);
  expect(owner.cash).toBe(cash + payout);
});

describe("bot 即席代答(ADR-0017 §3:bot 持牌即时代答不等满)", () => {
  it("bot 即席识破可能使自己耗竭的短兵相接", () => {
    const e = prepared(42, [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: true, guohao: "蜀" },
    ]);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const botSeat = userSeat === 0 ? 1 : 0;
    armUser(e, userSeat, ["短兵相接"]);
    setHand(e, botSeat, ["识破诡计"]);
    placePlayer(e, botSeat, user.position);
    setStamina(e, botSeat, 8);
    e.resolveJinnang("短兵相接");
    e.resolveJinnang("短兵相接", [botSeat]);
    // bot 即席代答:窗在同调用内收掉,相位不外显
    expect(e.turnPhase).not.toBe("AwaitingReaction");
    expect(e.pendingReaction).toBeNull();
    expect(e.players[botSeat].stamina).toBe(8);
    expect(e.jinnangDiscard).toContain("识破诡计");
  });

  it("bot 不替他人拆招:火烧指定的城在别人头上,bot 持识破也不用(照常结算)", () => {
    const e = prepared(42, [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
      { name: "C", isBot: true, guohao: "吴" },
    ]);
    const victimSeat = 1;
    const botSeat = 2;
    armPhase(e, { activeIndex: 0 });
    armUser(e, 0, ["火烧连营"]);
    setHand(e, botSeat, ["识破诡计"]);
    const victim = e.players[victimSeat];
    const capId = e.board.at(victim.capitalIndex)?.propertyId;
    victim.properties = [
      {
        burning: null,
        damageRanking: [],
        propertyId: capId!,
        group: "a",
        level: 3,
        maxLevel: 4,
        defense: 20,
      },
    ];
    for (const off of [1, 2]) {
      const t = e.board.at((victim.capitalIndex + off) % e.board.count);
      for (const p of e.players)
        p.properties = p.properties.filter((h) => h.propertyId !== t.propertyId);
    }
    e.resolveJinnang("火烧连营");
    e.resolveJinnang("火烧连营", [victim.capitalIndex]); // 城指向:中心=受害者都城(#1389)
    // bot 即席「不用」:窗收掉,火烧照常结算(份=受害者都城,与 bot 无涉)
    expect(e.pendingReaction).toBeNull();
    expect(victim.properties[0].defense).toBe(17);
    expect(e.players[botSeat].jinnangHand).toEqual(["识破诡计"]); // bot 不替他人拆招
  });

  it("bot 拦检启发:行人现金全场第一才拦(确定性),否则不用续走", () => {
    // 行人现金第一 → 即席拦检
    const a = marchUp({ ownerCards: ["半路杀出"], ownerBot: true });
    a.e.players[a.moverSeat].cash = 99999; // 行人现金第一
    scriptDice(a.e, { die: 2, rollDies: [5, 3] });
    a.e.rollAndMove();
    expect(a.e.turnPhase).not.toBe("AwaitingReaction"); // bot 即席应答+结算
    expect(a.mover.position).toBe(PASSED); // 拦停成功
    expect(a.owner.jinnangHand).toEqual([]);

    // 行人现金非第一 → 不拦,窗不开(即席不用),照常落原点
    const b = marchUp({ ownerCards: ["半路杀出"], ownerBot: true });
    b.e.players[b.ownerSeat].cash = 99999; // 城主更富,行人非第一
    b.e.rollAndMove();
    expect(b.e.turnPhase).not.toBe("AwaitingReaction");
    expect(b.mover.position).toBe(LAND);
    expect(b.owner.jinnangHand).toEqual(["半路杀出"]); // 牌未耗
  });
});

describe("主动技不可被识破(#229/#281 口径)", () => {
  it("火攻不经反应窗:受害者持识破也拦不住,牌不耗", () => {
    const e = prepared();
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const victimSeat = userSeat === 0 ? 1 : 0;
    const victim = e.players[victimSeat];
    setHand(e, userSeat, []); // 使用者清手:技后收卷不被 dealt 牌拽回出牌阶段
    setHand(e, victimSeat, ["识破诡计"]);
    const capId = e.board.at(victim.capitalIndex)?.propertyId;
    victim.properties = [
      {
        burning: null,
        damageRanking: [],
        propertyId: capId!,
        group: "a",
        level: 3,
        maxLevel: 4,
        defense: 20,
      },
    ];
    e.gainSkill(userSeat, "huogong");
    placePlayer(e, userSeat, victim.capitalIndex); // 布距离(#1388 城目标域):站上都城格(distance 0 ≤ 5)
    e.turnPhase = "AwaitingJinnang";
    e.resolveSkill("huogong"); // 入目标段
    e.resolveSkill("huogong", [victim.capitalIndex]); // 提交目标城 tileIndex
    expect(e.pendingReaction).toBeNull(); // 不开窗
    const phaseAfter = e.turnPhase as TurnPhase; // 断言收窄:结算收卷相位
    expect(phaseAfter).toBe("Roll");
    expect(victim.properties[0].level).toBe(3); // 火攻照常结算(10 点火焰伤害，等级不动)
    expect(victim.properties[0].defense).toBe(10); // 防御值 20→10
    expect(victim.jinnangHand).toEqual(["识破诡计"]); // 牌留手
  });
});

// 出牌指示线留痕通道(#281/P2-E 瞬态 jinnangPlays/drainJinnangPlays)已随 #423 项5 退役:
// 出牌线因果改事件批承载(jinnangAnnounced/jinnangVoided),批面由 test/game-events.test.ts
// 「识破窗全程」钉死,表现直译(jinnangPlayed)由 test/presentation/presentation.test.ts 钉死——
// 原留痕形状用例按退役处置,不重写(事件管线两层已全覆盖,重写即重复用例)。
describe("反应窗窗实例号(#284)", () => {
  it("窗实例号随快照恢复推回(#284 残留半边)", () => {
    const e = prepared();
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const victimSeat = userSeat === 0 ? 1 : 0;
    armUser(e, userSeat, ["横征暴敛"]);
    setHand(e, victimSeat, ["识破诡计"]);
    e.resolveJinnang("横征暴敛"); // 开窗取号(唯一取号口)
    const windowSeq = e.pendingReaction!.seq;
    expect(windowSeq).toBeGreaterThan(0);
    // 快照往返:恢复端 seq 计数器推回到快照见过的最大号(单调不回退)
    const snap = e.snapshot();
    const e2 = makeEngine(1);
    e2.restoreFromSnapshot(snap);
    expect(e2.jinnangSeq).toBe(windowSeq);
    expect(e2.pendingReaction?.seq).toBe(windowSeq);
  });
});

describe("botReactionDecision 纯决策口径(#281)", () => {
  /** 构造 bot 识破决策所读的窗态。 */
  function armCounterWindow(
    seats: SeatConfig[],
    view: Pick<JinnangReactionView, "cardId" | "userSeat" | "targets">,
  ) {
    const e = makeEngine(42, seats);
    finishSetup(e);
    armReaction(
      e,
      {
        kind: "jinnang",
        ...view,
        queriedBySeat: [],
        windowMs: REACTION_WINDOW_MS.jinnang,
      },
      { kind: "jinnang", userSeat: view.userSeat, cardId: view.cardId, targets: [] },
    );
    return e;
  }

  it("识破只自保:指定自己且净值划算才拆;指定他人不拆", () => {
    const e = armCounterWindow(SEATS3, {
      cardId: "短兵相接",
      userSeat: 0,
      targets: { kind: "seat", ids: [1] },
    });
    setHand(e, 1, ["识破诡计"]);
    setStamina(e, 1, 8);
    expect(botReactionDecision(e, 1)).toEqual({
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    });
    // 只有己城受击才值得出牌。
    const e2 = armCounterWindow(SEATS3, {
      cardId: "火烧连营",
      userSeat: 0,
      targets: { kind: "city", ids: [2] },
    });
    const tile2 = e2.board.at(2).propertyId!;
    for (const p of e2.players) p.properties = p.properties.filter((h) => h.propertyId !== tile2);
    grantProperty(e2, 2, tile2, 2); // 受击城归 seat2
    setHand(e2, 1, ["识破诡计"]);
    expect(botReactionDecision(e2, 1)).toEqual({ use: false });
    const freeTile = e2.board.tiles.find(
      (t) => t.propertyId && t.index !== 2 && e2.findOwner(t.propertyId) == null,
    )!;
    for (const p of e2.players)
      p.properties = p.properties.filter((h) => h.propertyId !== freeTile.propertyId);
    grantProperty(e2, 1, freeTile.propertyId!, 3); // 我名下 Lv3 城(降级价差 > 底价 100)
    const e3 = armCounterWindow(SEATS3, {
      cardId: "火烧连营",
      userSeat: 0,
      targets: { kind: "city", ids: [freeTile.index] },
    });
    grantProperty(e3, 1, freeTile.propertyId!, 3);
    setDefense(e3, 1, freeTile.propertyId!, 3);
    setHand(e3, 1, ["识破诡计"]);
    expect(botReactionDecision(e3, 1)).toEqual({
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    });
  });

  it("净值贪心:无损失/低损失不拆(军情密探情报无用)", () => {
    const e = armCounterWindow(SEATS3, {
      cardId: "军情密探",
      userSeat: 0,
      targets: { kind: "seat", ids: [1] },
    });
    setHand(e, 1, ["识破诡计"]);
    expect(botReactionDecision(e, 1)).toEqual({ use: false });
  });

  it("半路杀出:行人现金严格全场第一才拦;并列第一不拦", () => {
    const e = makeEngine(42, SEATS3);
    finishSetup(e);
    e.pendingReaction = {
      seq: 1, // #284:测试摆位给一个占位实例号(真实分配在 openReactionWindow)
      view: {
        kind: "march",
        cardId: "半路杀出",
        userSeat: 2,
        ownerSeat: 1,
        tileIndex: 10,
        windowMs: REACTION_WINDOW_MS.march,
      },
      answers: [],
      payload: {
        kind: "march",
        moverSeat: 2,
        tileIndex: 10,
        stepsToTile: 3,
        totalTiles: 5,
        resumeTiles: [11],
        landIndex: 11,
        fromPos: 9,
        steps: 2,
      },
    };
    setHand(e, 1, ["半路杀出"]);
    e.players[2].cash = 20000; // 行人第一
    e.players[1].cash = 10000;
    e.players[0].cash = 10000;
    expect(botReactionDecision(e, 1)).toEqual({ use: true, cardId: "半路杀出", handIndex: 0 });
    e.players[0].cash = 20000; // 并列第一:不拦
    expect(botReactionDecision(e, 1)).toEqual({ use: false });
  });
});

// ── 反识破链(识破可被识破,#571/ADR-0060)───────────────────────────────────
describe("反识破链(#571/ADR-0060)", () => {
  /** 火烧连营被城主识破后进入反识破窗,返回引擎与座位。 */
  function burnWithCounter(seed = 42) {
    const e = prepared(seed);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const victimSeat = userSeat === 0 ? 1 : 0;
    const victim = e.players[victimSeat];
    armUser(e, userSeat, ["火烧连营", "识破诡计"]); // 使用者持第二张识破(救计)
    setHand(e, victimSeat, ["识破诡计"]);
    const capId = e.board.at(victim.capitalIndex)?.propertyId;
    victim.properties = [
      {
        burning: null,
        damageRanking: [],
        propertyId: capId!,
        group: "a",
        level: 3,
        maxLevel: 4,
        defense: 20,
      },
    ];
    for (const off of [1, 2]) {
      const t = e.board.at((victim.capitalIndex + off) % e.board.count);
      for (const p of e.players)
        p.properties = p.properties.filter((h) => h.propertyId !== t.propertyId);
    }
    e.resolveJinnang("火烧连营");
    e.resolveJinnang("火烧连营", [victim.capitalIndex]); // 城指向:中心=都城(#1389),根窗挂起
    e.respondReaction(victimSeat, true, "识破诡计"); // victim 拆 → 链环窗挂起
    return { e, userSeat, victimSeat, victim, capTile: victim.capitalIndex };
  }

  it("救计:原使用者反识破→计恢复照常结算,三牌皆耗、被反识破不回手", () => {
    const { e, userSeat, victimSeat, victim } = burnWithCounter();
    expect(e.turnPhase).toBe("AwaitingReaction"); // 链环窗(询问原使用者)
    expect(jinnangView(e).cardId).toBe("识破诡计");
    expect(jinnangView(e).windowMs).toBe(30_000);
    expect(jinnangView(e).userSeat).toBe(victimSeat);
    expect(e.players[victimSeat].jinnangHand).toEqual([]); // 宣布环已扣账
    e.respondReaction(userSeat, true, "识破诡计"); // 救计
    expect(e.pendingReaction).toBeNull(); // victim 空手无人可反:站住(negatesRoot=false)→ 计恢复
    expect(victim.properties[0].defense).toBe(17);
    expect(e.players[userSeat].jinnangHand).toEqual([]); // 火烧+救计识破皆耗
    expect(e.players[victimSeat].jinnangHand).toEqual([]); // 被反识破也不回手
    expect(e.jinnangDiscard.filter((c) => c === "识破诡计").length).toBe(2);
    expect(e.turnPhase).toBe("Roll");
  });

  it("链中快照往返:counter 载荷(根上下文/negatesRoot)保真,恢复端续答收链", () => {
    const { e, userSeat, victimSeat } = burnWithCounter();
    const snap = e.snapshot();
    const e2 = makeEngine(1);
    e2.restoreFromSnapshot(snap);
    expect(e2.pendingReaction).toEqual(e.pendingReaction); // counter 载荷随挂起态往返
    e2.respondReaction(userSeat, true, "识破诡计");
    expect(e2.pendingReaction).toBeNull();
    expect(e2.players[victimSeat].properties[0].defense).toBe(17);
  });

  it("识破横征暴敛后，第三席仍持牌也不触发反识破窗", () => {
    const e = prepared(42, SEATS3);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const others = [0, 1, 2].filter((i) => i !== userSeat);
    const [x, y] = others;
    armUser(e, userSeat, ["横征暴敛"]);
    setHand(e, x, ["识破诡计"]);
    setHand(e, y, ["识破诡计"]);
    e.players[x].cash = 500;
    e.players[y].cash = 500;
    const userCashBefore = user.cash;
    e.resolveJinnang("横征暴敛");
    expect(jinnangView(e).queriedBySeat).toEqual([x, y]);
    e.respondReaction(x, true, "识破诡计"); // x 自保
    e.respondReaction(y, false); // y 根窗不用
    expect(e.pendingReaction).toBeNull();
    expect(e.players[x].cash).toBe(500);
    expect(e.players[y].cash).toBe(500);
    expect(user.cash).toBe(userCashBefore);
    expect(e.players[x].jinnangHand).toEqual([]);
    expect(e.players[y].jinnangHand).toEqual(["识破诡计"]);
  });
});
// ── 反识破链环 bot 决策 ──
describe("botReactionDecision 链环口径(#571)", () => {
  /** 构造 bot 反识破决策所读的链环窗态。 */
  function armChainWindow(
    seats: SeatConfig[],
    opts: { rootUserSeat: number; rootCardId: string; targetSeats: number[]; negatesRoot: boolean },
  ) {
    const e = makeEngine(42, seats);
    finishSetup(e);
    armReaction(
      e,
      {
        kind: "jinnang",
        cardId: "识破诡计",
        userSeat: 2,
        targets: { kind: "seat", ids: opts.targetSeats },
        counter: {
          rootCardId: opts.rootCardId,
          rootUserSeat: opts.rootUserSeat,
          negatesRoot: opts.negatesRoot,
          countered: opts.negatesRoot ? null : { seat: 0, cardId: "识破诡计" },
        },
        queriedBySeat: [],
        windowMs: REACTION_WINDOW_MS.jinnang,
      },
      {
        kind: "counter",
        userSeat: 2,
        cardId: "识破诡计",
        root: { userSeat: opts.rootUserSeat, cardId: opts.rootCardId, targets: [] },
        negatesRoot: opts.negatesRoot,
      },
    );
    return e;
  }

  it("原出牌 bot 按全部贡赋估算恢复横征暴敛", () => {
    const seats = ["魏", "蜀", "吴", "秦", "汉", "楚", "燕"].map((guohao) => ({
      name: guohao,
      guohao,
      isBot: false,
    }));
    const e = armChainWindow(seats, {
      rootUserSeat: 1,
      rootCardId: "横征暴敛",
      targetSeats: [0, 2, 3, 4, 5, 6],
      negatesRoot: true,
    });
    setHand(e, 1, ["识破诡计"]);
    e.players[0].cash = 60;
    e.players[2].cash = 60;
    expect(botReactionDecision(e, 1)).toEqual({ use: true, cardId: "识破诡计", handIndex: 0 });
  });

  it("别人的计被拆不救:negatesRoot=true 且链根非我 → 不用", () => {
    const e = armChainWindow(SEATS3, {
      rootUserSeat: 0,
      rootCardId: "横征暴敛",
      targetSeats: [1, 2],
      negatesRoot: true,
    });
    setHand(e, 1, ["识破诡计"]);
    expect(botReactionDecision(e, 1)).toEqual({ use: false });
  });

  it("面临耗竭的 bot 可以再次取消已经恢复的短兵相接", () => {
    const e = armChainWindow(SEATS3, {
      rootUserSeat: 0,
      rootCardId: "短兵相接",
      targetSeats: [1],
      negatesRoot: false,
    });
    setHand(e, 1, ["识破诡计"]);
    setStamina(e, 1, 8);
    expect(botReactionDecision(e, 1)).toEqual({ use: true, cardId: "识破诡计", handIndex: 0 });
  });

  it("根计恢复后没有受到影响的 bot 放弃应答", () => {
    const e = armChainWindow(SEATS3, {
      rootUserSeat: 0,
      rootCardId: "兵粮寸断",
      targetSeats: [2],
      negatesRoot: false,
    });
    setHand(e, 1, ["识破诡计"]);
    expect(botReactionDecision(e, 1)).toEqual({ use: false });
  });

  it("恢复横征暴敛所得不足牌值时放弃", () => {
    const e = armChainWindow(SEATS3, {
      rootUserSeat: 1,
      rootCardId: "横征暴敛",
      targetSeats: [0, 2],
      negatesRoot: true,
    });
    setHand(e, 1, ["识破诡计"]);
    e.players[0].cash = 20;
    e.players[2].cash = 50;
    expect(botReactionDecision(e, 1)).toEqual({ use: false });
  });
});
