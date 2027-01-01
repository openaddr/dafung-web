// 核对技能、锦囊、破产和落地等事件的字段与顺序，定义见 packages/core/src/engine/game-events.ts。
import { describe, it, expect } from "bun:test";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import {
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import { beginGameEventBatch, type GameEvent } from "@dafung/core/engine/game-events";
import { makeEngine, finishSetupWithoutJinnang as finishSetup } from "./guanzhong-opening";
import { freeProperty, landActiveAt, placeForUnownedLanding, unownedRoute } from "./city-route";

/** 事件 kind 序列速读。 */
const kinds = (events: GameEvent[]) => events.map((ev) => ev.kind);

describe("事件流(#384):诸侯被动技击发 skillFired", () => {
  it("六六大顺在行军掷出 6 点后、落格前入账，座位为持技者", () => {
    const e = makeEngine(11);
    finishSetup(e);
    const mover = e.activePlayer;
    const seat = e.players.indexOf(mover);
    e.gainSkill(seat, "zhijin");
    placePlayer(e, seat, unownedRoute(e, 7)[0].index);
    pinDice(e, "march", [6]);
    beginGameEventBatch(e);
    e.rollAndMove();
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual([
      "diceRolled",
      "cashChanged",
      "skillFired",
      "marchArrived",
      "landingResolved",
    ]);
    expect(events[2]).toMatchObject({
      kind: "skillFired",
      seat,
      skillId: "zhijin",
      moment: "DieRolled",
    });
    expect(mover.heldSkills[0].lastFiredRound).toBe(e.round); // 击发=落账+记冷却
  });
});

describe("事件流(#384):诸侯主动技发动 skillActivated", () => {
  it("火攻发动后下发目标城伤害和即时奖励", () => {
    const e = makeEngine(3);
    finishSetup(e);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const otherSeat = userSeat === 0 ? 1 : 0;
    e.gainSkill(e.activeIndex, "huogong");
    // 布场(#1388 城目标域):射程内给对手授一座 Lv>0 城(placePlayer 布距离 + grantProperty)
    const victim = e.players[otherSeat];
    const spare = e.board.tiles.find(
      (t) => t.propertyId != null && e.board.distance(user.position, t.index) <= 3,
    )!;
    grantProperty(e, otherSeat, spare.propertyId!, 2);
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    beginGameEventBatch(e);
    e.resolveSkill("huogong"); // 城目标域:先入目标段
    e.resolveSkill("huogong", [spare.index]); // 选定目标城(tileIndex 提交),发动
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual([
      "jinnangTargetStepChanged",
      "skillActivated",
      "propertyDamaged",
      "cashChanged",
      "jinnangPhaseResumed",
    ]);
    const [selection, activation] = events;
    expect(selection).toMatchObject({ seat: userSeat, pendingSkill: { skillId: "huogong" } });
    expect(activation).toMatchObject({
      kind: "skillActivated",
      seat: userSeat,
      skillId: "huogong",
      skillKind: "fireBlast",
      targetTileIndex: spare.index,
    });
    expect("targetSeat" in activation).toBe(false); // 城目标域不带座位字段
    expect(victim.properties.find((h) => h.propertyId === spare.propertyId)?.defense).toBe(
      fullDefenseOf(2) - 10,
    ); // 火焰伤害 10 点落账(防御值 30→20)
  });
});

// ─────────────── #385 缺口闭合:演出映射事件(六处缺口的事件侧) ───────────────
describe("无法购地或升级时的 propertyRejected 事件", () => {
  it("银两不足:无主城自动不取,产出 [propertyRejected(insufficient-cash), turnEnded, turnStarted]", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const p = e.activePlayer;
    const { tile, def } = freeProperty(e);
    setCash(e, e.activeIndex, def.purchasePrice - 1); // 银两不足
    beginGameEventBatch(e);
    landActiveAt(e, tile.index);
    const events = e.snapshot().events;
    expect(kinds(events).slice(0, 3)).toEqual(["propertyRejected", "turnEnded", "turnStarted"]);
    expect(events[0]).toMatchObject({
      kind: "propertyRejected",
      seat: e.players.indexOf(p),
      propertyId: def.id,
      reason: "insufficient-cash",
    });
  });

  it("己城满级时无法升级，reason 为 maxed", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { tile, def } = freeProperty(e);
    grantProperty(e, e.activeIndex, def.id, def.maxLevel);
    beginGameEventBatch(e);
    landActiveAt(e, tile.index);
    expect(e.snapshot().events[0]).toMatchObject({
      kind: "propertyRejected",
      propertyId: def.id,
      reason: "maxed",
    });
  });
});

describe("事件流(#385 缺口 2):破产清算逐城易主 assetTransferred", () => {
  it.each(["银行", "对座"])("欠款归%s时，先归还都城并扫账，再按债主座位宣告破产", (payee) => {
    const e = makeEngine(5);
    finishSetup(e);
    const mover = e.activePlayer;
    const seat = e.activeIndex;
    const creditorSeat = payee === "银行" ? null : 1 - seat;
    const creditor = creditorSeat === null ? null : e.players[creditorSeat];
    const capPropId = e.board.at(mover.capitalIndex).propertyId;
    setCash(e, seat, 50);
    beginGameEventBatch(e);
    expect(e.payOrLiquidate(mover, creditor, 200)).toBe("liquidating");
    e.declareBankruptcy();
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual([
      "assetTransferred",
      "bankruptcySwept",
      "playerBankrupt",
      "turnEnded",
      "gameOver",
    ]);
    expect(events[0]).toMatchObject({
      kind: "assetTransferred",
      seat,
      propertyId: capPropId,
      toSeat: null,
      holding: null,
    });
    expect(events[1]).toMatchObject({
      kind: "bankruptcySwept",
      seat,
      creditor: creditorSeat === null ? null : { seat: creditorSeat },
    });
    expect(events[2]).toMatchObject({ kind: "playerBankrupt", seat, creditorSeat });
  });
});

describe("事件流(#385 缺口 3):行军路径随事件 marchArrived.path", () => {
  it("主路行军:path.from=起点、landIndex=落点、traversed=逐格(合并批多段各播各段的数据基础)", () => {
    const e = makeEngine(11);
    finishSetup(e);
    const mover = e.activePlayer;
    const { from, die } = placeForUnownedLanding(e);
    beginGameEventBatch(e);
    e.rollAndMove();
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual(["diceRolled", "marchArrived", "landingResolved"]); // 落无主城进决策,回合未收尾
    const march = events[1] as Extract<GameEvent, { kind: "marchArrived" }>;
    expect(march.tileIndex).toBe(mover.position);
    expect(march.path.from).toBe(from);
    expect(march.path.landIndex).toBe(march.tileIndex);
    expect(march.path.traversed).toHaveLength(die);
  });

  it("途经己方都城时，capitalHalt 将行军路径截断到都城", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const seat = e.activeIndex;
    const { capitalIndex } = e.activePlayer;
    const { count } = e.board;
    const from = (capitalIndex - 2 + count) % count;
    const beforeCapital = (from + 1) % count;
    placePlayer(e, seat, from);
    pinDice(e, "march", [3]);

    beginGameEventBatch(e);
    e.rollAndMove();
    const events = e.snapshot().events;
    expect(events.find(({ kind }) => kind === "diceRolled")).toMatchObject({ seat, die: 3 });
    expect(events.find(({ kind }) => kind === "capitalHalt")).toMatchObject({
      seat,
      tileIndex: capitalIndex,
      path: { from, landIndex: capitalIndex, traversed: [beforeCapital, capitalIndex] },
    });
  });
});

describe("事件流(#385 缺口 5):中招/窃宝/技得银", () => {
  it("兵粮寸断中招:产出 [jinnangAnnounced, jinnangInflicted],targetSeat=中招者", () => {
    const e = makeEngine(3);
    finishSetup(e);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const otherSeat = userSeat === 0 ? 1 : 0;
    giveJinnang(e, userSeat, ["兵粮寸断"]);
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    e.resolveJinnang("兵粮寸断");
    beginGameEventBatch(e);
    e.resolveJinnang("兵粮寸断", [otherSeat]); // 选定目标,执行
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual(["jinnangAnnounced", "jinnangInflicted", "jinnangPhaseResumed"]);
    expect(events[1]).toMatchObject({
      kind: "jinnangInflicted",
      seat: userSeat,
      cardId: "兵粮寸断",
      targetSeat: otherSeat,
    });
    expect(e.players[otherSeat].skipNextDraw).toBe(true);
  });

  it("窃玉偷香:产出 [jinnangAnnounced, treasureGained, treasureStolen](#455 A4 增派 TreasureGained 时机→事件),失主/珍宝名随事件(id 带流水号,名字不入查表)", () => {
    const e = makeEngine(3);
    finishSetup(e);
    const user = e.activePlayer;
    const userSeat = e.players.indexOf(user);
    const otherSeat = userSeat === 0 ? 1 : 0;
    giveTreasure(e, otherSeat, [{ id: "seal-1", name: "传国玉玺", level: 7, count: 1, desc: "" }]);
    giveJinnang(e, userSeat, ["窃玉偷香"]);
    armPhase(e, { turnPhase: "AwaitingJinnang" });
    e.resolveJinnang("窃玉偷香");
    beginGameEventBatch(e);
    e.resolveJinnang("窃玉偷香", [otherSeat]);
    const events = e.snapshot().events;
    expect(kinds(events)).toEqual([
      "jinnangAnnounced",
      "treasureGained",
      "treasureStolen",
      "jinnangPhaseResumed",
    ]);
    expect(events[1]).toMatchObject({
      kind: "treasureGained",
      seat: userSeat, // subject=窃方
      treasureId: "seal-1",
    });
    expect(events[2]).toMatchObject({
      kind: "treasureStolen",
      seat: userSeat,
      victimSeat: otherSeat,
      treasureId: "seal-1",
      treasureName: "传国玉玺",
    });
    expect(e.players[otherSeat].treasures).toHaveLength(0);
    expect(user.treasures.map((x) => x.id)).toEqual(["seal-1"]);
  });

  it("技能银两变动的事件和日志记录相同方向，零差额无银两日志", () => {
    const e = makeEngine(3);
    finishSetup(e);
    beginGameEventBatch(e);
    const logOffset = e.log.length;
    const ctx = {
      moment: "CashLost" as const,
      subject: 1,
      owner: 0,
      skillId: "yuli",
    };
    e.grantSkillCash(0, 50, ctx);
    e.grantSkillCash(1, -20, ctx);
    e.grantSkillCash(1, 0, ctx);

    expect(e.snapshot().events).toMatchObject([
      { kind: "cashChanged", seat: 0, delta: 50, reason: "skill" },
      { kind: "cashChanged", seat: 1, delta: -20, reason: "skill" },
      { kind: "cashChanged", seat: 1, delta: 0, reason: "skill" },
    ]);
    const cashRows = e.log.slice(logOffset);
    expect(cashRows).toMatchObject([
      { player: e.players[0].guohao, amount: 50 },
      { player: e.players[1].guohao, amount: -20 },
    ]);
    expect(cashRows[1].detail).toContain("skillCash owner=p0 seat=1");
  });
});
