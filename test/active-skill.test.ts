import { answerRoundSkillDraft } from "./round-skill-answers";
// 诸侯主动技 + 出牌阶段合并窗单测(#188 档 3):冷却闸门、目标校验(复用 #226 守卫)、
// 三技结算、快照往返、bot 决策(策略/看门狗/托管)。缝约定同 test/bot-jinnang.test.ts
// (makeEngine/finishSetup/armJinnang 模式复制,不 import 测试文件;只测引擎公共面)。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { isActiveSkill, skillById } from "@dafung/core/engine/skills";
import { SKILLS } from "@dafung/core/engine/skills";
import { hasUsableJinnang, skillOptionId } from "@dafung/core/engine/choices";
import { botAct, activeSkillIntent } from "@dafung/core/engine/bot";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { projectGameLog } from "@dafung/core/room/seat-projection";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";

const MAP = loadMap(guanzhongData);

const SEATS2: SeatConfig[] = [
  { name: "A", isBot: false, guohao: "魏" },
  { name: "B", isBot: true },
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
    if (e.players[idx].isBot) {
      e.aiSetupStep();
    } else {
      const capIdx = e.firstAvailableCapitalIndex();
      if (capIdx < 0) break;
      e.pickCapital(idx, capIdx);
    }
  }
}

/** 开好局并清掉开局锦囊卷轴(seed 42 开局必弹),当前玩家处可测态。 */
function prepared(seed?: number, seats?: SeatConfig[]) {
  const e = makeEngine(seed, seats);
  finishSetup(e);
  if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
  return e;
}

/** 单独保留受试技能，停在本席出牌阶段。 */
function armSkill(e: GameEngine, skillId: string) {
  e.gainSkill(e.activeIndex, skillId);
  giveJinnang(e, e.activeIndex, []);
  armPhase(e, { turnPhase: "AwaitingJinnang" });
  return e.activePlayer;
}

const skillOpt = (e: GameEngine, skillId: string) =>
  e.choicesFor().find((option) => option.id === skillOptionId(skillId));

const seatOpt = (e: GameEngine, seat: number) => e.choicesFor().find((o) => o.id === `t${seat}`);

/** 城目标段候选选项(#1388):按提交通道 tileIndex 取候选。 */
const cityOpt = (e: GameEngine, tileIndex: number) =>
  e.choicesFor().find((o) => o.targetTileIndex === tileIndex);

/** 把一座无主普通城授给 seat 并拉到指定等级(种植件 grantProperty,防御随等级回满)。
 *  anchorTileIndex/maxDist:只在锚点 maxDist 格内选城(火攻射程布景用);选不中当场炸。 */
function grantCityNear(
  e: GameEngine,
  seat: number,
  level: number,
  anchorTileIndex: number,
  maxDist = 5,
): { propertyId: string; tileIndex: number } {
  const taken = new Set(e.players.flatMap((p) => p.properties.map((h) => h.propertyId)));
  const tile = e.board.tiles.find(
    (t) =>
      t.event == null &&
      t.propertyId != null &&
      !taken.has(t.propertyId) &&
      e.board.distance(anchorTileIndex, t.index) <= maxDist,
  );
  if (tile == null || tile.propertyId == null)
    throw new Error(`测试布场:锚点 ${anchorTileIndex} ${maxDist} 格内无空闲普通城`);
  grantProperty(e, seat, tile.propertyId, level);
  return { propertyId: tile.propertyId, tileIndex: tile.index };
}

/** 派发时机记录(同 test/timing.test.ts recordMomentCtx 缝约定):spy 不改行为只记账。 */
function recordMomentKinds(e: GameEngine): string[] {
  const kinds: string[] = [];
  const orig = e.dispatchMoment.bind(e);
  e.dispatchMoment = (...args) => {
    kinds.push(args[0]);
    return orig(...args);
  };
  return kinds;
}

describe("出牌阶段:主动技选项集(#188 档 3)", () => {
  it("无目标技发动后进入冷却，冷却期满可再用", () => {
    const e = prepared();
    armSkill(e, "leigu");
    const opt = skillOpt(e, "leigu");
    expect(opt?.id).toBe("skill:leigu");
    expect(opt?.label).toBe("擂鼓");
    expect(opt?.available).toBe(true);
    expect(opt?.skillText).toContain("擂鼓");
    expect(hasUsableJinnang(e)).toBe(true);
    // 发动:冷却记账 + 无目标域直接结算(直落本实例槽内账)
    e.resolveSkill("leigu");
    expect(e.activePlayer.heldSkills[0].lastFiredRound).toBe(e.round);
    expect(e.marchBonus).toBe(2);
    expect(e.turnPhase).toBe("Roll"); // 唯一技进冷却 → 收卷(零可用静默跳过口径)
    // 冷却闸门:重开窗口 → 灰置带剩余轮数;跨过冷却轮 → 复活
    e.turnPhase = "AwaitingJinnang";
    const cd = skillOpt(e, "leigu");
    expect(cd?.available).toBe(false);
    expect(cd?.reason).toContain("冷却");
    expect(hasUsableJinnang(e)).toBe(false);
    e.round += 4;
    expect(skillOpt(e, "leigu")?.available).toBe(true);
  });

  it("费用技(赈济)银两不足灰置「银两不足」;作罢不记冷却", () => {
    const e = prepared();
    const p = armSkill(e, "zhenji");
    p.cash = 50; // 付不起 100
    expect(skillOpt(e, "zhenji")?.available).toBe(false);
    expect(skillOpt(e, "zhenji")?.reason).toBe("银两不足");
    // 付得起 → 入目标段;any 域含自己
    p.cash = 5000;
    e.resolveSkill("zhenji");
    expect(e.pendingSkill).toEqual({ skillId: "zhenji" });
    expect(seatOpt(e, 0)?.available).toBe(true);
    setCash(e, e.activeIndex, 99);
    e.resolveSkill("zhenji", [e.activeIndex]);
    expect(e.pendingSkill).toEqual({ skillId: "zhenji" });
    expect(e.activePlayer.cash).toBe(99);
    expect(e.activePlayer.heldSkills[0].lastFiredRound).toBeNull();
    e.resolveSkill("zhenji", undefined, true); // 作罢:不记冷却
    expect(e.pendingSkill).toBe(null);
    expect(e.activePlayer.heldSkills[0].lastFiredRound).toBeNull();
  });
});

describe("主动技结算(#188 档 3)", () => {
  it("赈济:付 100 为目标 +30 体力(clamp 上限)", () => {
    const e = prepared();
    e.turnPhase = "AwaitingJinnang";
    const hua = armSkill(e, "zhenji");
    hua.cash = 1000;
    e.players[1].stamina = 90;
    const logOffset = e.log.length;
    e.resolveSkill("zhenji"); // 入目标段
    e.resolveSkill("zhenji", [1]); // 提交目标
    expect(hua.cash).toBe(900); // 付 100
    expect(e.players[1].stamina).toBe(100); // 90 + 30 → clamp 100
    const cashRows = projectGameLog(e.log, logOffset).filter((line) => line.amount !== undefined);
    expect(cashRows).toMatchObject([{ player: hua.guohao, amount: -100 }]);
    expect(cashRows[0].detail).toContain(`skillRelief owner=${hua.id} skill=zhenji`);
  });

  it("擂鼓:本回合掷骰步数 +2(骰面不变),行军后清零;快照往返:冷却/目标段/加成保真", () => {
    const e = prepared();
    const p = armSkill(e, "leigu");
    e.resolveSkill("leigu");
    expect(e.marchBonus).toBe(2);
    // 快照往返(发动与掷骰之间被广播/落盘的场 面)
    const snap = e.snapshot();
    const mirror = makeEngine(1);
    mirror.restoreFromSnapshot(snap);
    // 槽位全量随快照走(#785):布场时已收窄到受试技,镜像端原样还原,无需再收窄
    expect(mirror.marchBonus).toBe(2);
    expect(mirror.activePlayer.heldSkills[0].lastFiredRound).toBe(e.round);
    expect(mirror.turnPhase).toBe("Roll");
    // 行军消费:steps = die + 2(与 board.computePath 期望落点一致),加成清零
    // (先抓行军者引用:落点若是税关等自动收尾格,rollAndMove 后回合已推进,activePlayer 易主)
    const mover = mirror.activePlayer;
    const startPos = mover.position;
    mirror.rollAndMove();
    const die = mirror.presentation.lastRoll!.die;
    const path = mirror.board.computePath(startPos, die + 2, mover.capitalIndex);
    const expected =
      path.passedCapital && path.landIndex !== mover.capitalIndex
        ? mover.capitalIndex
        : path.landIndex;
    expect(mover.position).toBe(expected);
    expect(mirror.marchBonus).toBe(0);
    expect(
      mirror.log.some((l) => l.detail.includes(`steps=${die + 2}`) && l.detail.includes("bonus=2")),
    ).toBe(true);
    void p;
  });

  it("快照往返:技能目标段载荷(按技能定位)随快照走,镜像端可继续选人/选城结算", () => {
    const e = prepared();
    armSkill(e, "zhenji");
    e.resolveSkill("zhenji"); // 入目标段
    expect(e.pendingSkill).toEqual({ skillId: "zhenji" });
    const mirror = makeEngine(1);
    mirror.restoreFromSnapshot(e.snapshot());
    expect(mirror.pendingSkill).toEqual({ skillId: "zhenji" }); // 技能定位随存档恢复
    expect(JSON.stringify(mirror.choicesFor())).toBe(JSON.stringify(e.choicesFor()));
    // 镜像端续推:目标段提交照常结算(载荷已在快照里,无需再入段)
    const staminaBefore = mirror.players[1].stamina;
    mirror.resolveSkill("zhenji", [1]);
    expect(mirror.players[1].stamina).toBe(Math.min(100, staminaBefore + 30));
    expect(mirror.pendingSkill).toBe(null);
    // 城目标域(#1388):载荷形状同一对,候选清单随攻方位置派生、往返逐字一致,镜像端可继续点城结算
    const e3 = prepared();
    armSkill(e3, "huogong");
    const me3 = e3.activeIndex;
    const granted = grantCityNear(e3, 1 - me3, 2, e3.players[me3].position);
    placePlayer(e3, me3, granted.tileIndex);
    e3.resolveSkill("huogong");
    expect(e3.pendingSkill).toEqual({ skillId: "huogong" });
    const mirror3 = makeEngine(1);
    mirror3.restoreFromSnapshot(e3.snapshot());
    expect(mirror3.pendingSkill).toEqual({ skillId: "huogong" });
    expect(JSON.stringify(mirror3.choicesFor())).toBe(JSON.stringify(e3.choicesFor()));
    mirror3.resolveSkill("huogong", [granted.tileIndex]);
    expect(
      mirror3.players[1 - me3].properties.find((h) => h.propertyId === granted.propertyId)?.defense,
    ).toBe(fullDefenseOf(2) - 10);
  });
});

describe("出牌阶段 bot 决策(#188 档 3)", () => {
  it("strategy:无牌有就绪技 → 裸调出技(擂鼓发动);代驾(接管/托管)同走本入口按策略出技(#580)", () => {
    const e = prepared();
    armSkill(e, "leigu");
    botAct(e);
    expect(e.marchBonus).toBe(2);
    expect(e.turnPhase).toBe("Roll");
  });

  it("strategy:中途停在技能目标段 → 裸调续推目标段不卡死(#580 同款入口)", () => {
    const e2 = prepared();
    armSkill(e2, "zhenji");
    e2.resolveSkill("zhenji"); // 入目标段
    botAct(e2);
    expect(e2.pendingSkill).toBe(null);
    expect(e2.turnPhase).toBe("Roll");
  });
});

// ── 火攻定向化(#1388 T2 城目标域,规格 #1386)──
describe("火攻定向化(#1388 T2 城目标域)", () => {
  it("射程门(#1386 双向距离):5 格内城入候选(携城名/城主/距离/城 id),6 格外拒;段内改位后越权提交被引擎复验拒绝", () => {
    const e = prepared();
    armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const { propertyId, tileIndex } = grantCityNear(e, foeSeat, 2, e.players[me].position);
    const n = e.board.count;
    placePlayer(e, me, (tileIndex - 5 + n) % n); // 距离恰 5(布景距离用 placePlayer,#1295)
    expect(skillOpt(e, "huogong")?.available).toBe(true);
    e.resolveSkill("huogong"); // 入目标段
    const cand = cityOpt(e, tileIndex);
    expect(cand?.id).toBe(`c${tileIndex}`); // 候选 id 拼接单源 choices.cityTargetOptionId
    expect(cand?.label).toBe(e.board.at(tileIndex).name);
    expect(cand).toMatchObject({
      targetPropertyId: propertyId,
      targetOwnerSeat: foeSeat,
      targetDistance: 5,
      targetTileIndex: tileIndex,
    });
    // 段内攻方改位到 6 格外(客户端陈旧载荷场景):提交越权目标被选项集复验拒绝——不结算不记冷却
    placePlayer(e, me, (tileIndex - 6 + n) % n);
    e.resolveSkill("huogong", [tileIndex]);
    expect(e.pendingSkill).toEqual({ skillId: "huogong" }); // 段未消费
    expect(e.activePlayer.heldSkills[0].lastFiredRound).toBeNull();
    expect(e.players[foeSeat].properties.find((h) => h.propertyId === propertyId)?.defense).toBe(
      fullDefenseOf(2),
    ); // 满值未动
    e.resolveSkill("huogong", undefined, true); // 作罢出段(不记冷却)
    expect(e.pendingSkill).toBe(null);
  });

  it("目标门:1 级敌城与都城可选,己城与无主城不可选;都城可降级", () => {
    const e = prepared();
    armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const myCapTile = e.players[me].capitalIndex;
    const foeCapTile = e.players[foeSeat].capitalIndex;
    const foeCap = e.board.at(foeCapTile).propertyId!;
    // 开局全场 1 级:站上对手都城格,1 级都城也可指定。
    placePlayer(e, me, foeCapTile);
    expect(skillOpt(e, "huogong")?.available).toBe(true);
    // 己城升至 2 级 + 对手获一座射程内 1 级城;己城与其余无主城均不可选。
    grantProperty(e, me, e.board.at(myCapTile).propertyId!, 2);
    const nearTile = e.board.tiles.find(
      (t) =>
        t.event == null &&
        t.propertyId != null &&
        e.board.distance(myCapTile, t.index) <= 5 &&
        e.findOwner(t.propertyId) == null,
    );
    if (nearTile == null || nearTile.propertyId == null)
      throw new Error("测试布场:己都城 5 格内无无主城(换种子)"); // 零兜底
    grantProperty(e, foeSeat, nearTile.propertyId, 1);
    placePlayer(e, me, myCapTile);
    e.resolveSkill("huogong"); // 入目标段:候选=合法城清单(#1388 城目标段形制)
    const cands = e.choicesFor().filter((o) => o.targetTileIndex != null);
    expect(cands.map((o) => o.targetPropertyId)).toContain(nearTile.propertyId);
    expect(cands.every((o) => o.targetOwnerSeat === foeSeat)).toBe(true);
    // 都城合法:对手都城升至 2 级、防御压到 1;段仍开着(候选随攻方位置重算),段内指定都城
    grantProperty(e, foeSeat, foeCap, 2);
    setDefense(e, foeSeat, foeCap, 1);
    placePlayer(e, me, foeCapTile);
    e.resolveSkill("huogong", [foeCapTile]); // 指定都城
    const capH = e.players[foeSeat].properties.find((h) => h.propertyId === foeCap)!;
    expect(capH.level).toBe(1); // 都城降 1 级(可降)
    expect(capH.defense).toBe(fullDefenseOf(1)); // 回满新等级满值(resetToFull 单口)
    expect(e.findOwner(foeCap)).not.toBe(null); // 都城不可失
  });

  it("连续火攻打空 1 级非都城后，出手者满防接手并记冷却", () => {
    const e = prepared();
    const user = armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const { propertyId, tileIndex } = grantCityNear(e, foeSeat, 1, user.position);
    placePlayer(e, me, tileIndex);
    const dispatched = recordMomentKinds(e);
    const skill = skillById("huogong");
    if (!isActiveSkill(skill)) throw new Error("火攻必须是主动技");
    const victim = e.players[foeSeat];
    for (let shot = 0; shot < 4; shot += 1) {
      const remaining = victim.properties.find((h) => h.propertyId === propertyId)!.defense;
      armPhase(e, { turnPhase: "AwaitingJinnang" });
      e.resolveSkill("huogong");
      expect(cityOpt(e, tileIndex)?.available).toBe(true);
      e.resolveSkill("huogong", [tileIndex]);
      expect(user.heldSkills[0].lastFiredRound).toBe(e.round);
      if (remaining > 10) {
        expect(
          e.players[foeSeat].properties.find((h) => h.propertyId === propertyId),
        ).toMatchObject({
          level: 1,
          defense: remaining - 10,
        });
        const readyRound = e.round + skill.cooldown;
        while (e.round < readyRound || e.activeIndex !== me) {
          e.endTurn();
          if (e.pendingRoundSkillDraft !== null) answerRoundSkillDraft(e);
        }
      }
    }
    expect(e.findOwner(propertyId)).toBe(user);
    expect(user.properties.find((h) => h.propertyId === propertyId)).toMatchObject({
      level: 1,
      defense: fullDefenseOf(1),
      damageRanking: [],
    });
    expect(e.propertyChanges).toContainEqual({
      tileIndex,
      level: 1,
      ownerColorIndex: user.colorIndex,
      levelChanged: false,
      ownerChanged: true,
    });
    const line = e.log.find(
      (l) => l.detail.includes(`prop=${propertyId}`) && l.detail.includes("outcome=lost"),
    );
    expect(line?.brief).toContain(`城归${user.guohao}`);
    expect(dispatched.filter((m) => m === "PropertyDemolished" || m === "PropertyLost")).toEqual([
      "PropertyLost",
    ]);
  });

  it("1 级都城:火攻打空防御仍保留城池", () => {
    const e = prepared();
    armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const tileIndex = e.players[foeSeat].capitalIndex;
    const propertyId = e.board.at(tileIndex).propertyId!;
    setDefense(e, foeSeat, propertyId, 1);
    placePlayer(e, me, tileIndex);
    e.resolveSkill("huogong");
    e.resolveSkill("huogong", [tileIndex]);
    expect(e.findOwner(propertyId)).toBe(e.players[foeSeat]);
    expect(e.players[foeSeat].properties.find((h) => h.propertyId === propertyId)).toMatchObject({
      level: 1,
      defense: 0,
    });
    expect(e.log.find((l) => l.detail.includes("skillFireCity"))?.brief).toContain("防御值打空");
  });

  it("结算·absorbed:防御值 30→20 纯扣防,战报「主动技【火攻】…防御值降至 N」;作罢不记冷却;冷却在账(5 轮)", () => {
    const e = prepared();
    armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const { propertyId, tileIndex } = grantCityNear(e, foeSeat, 2, e.players[me].position);
    placePlayer(e, me, tileIndex); // 站上目标城格(距离 0 ≤ 5)
    // 作罢不记冷却
    e.resolveSkill("huogong");
    expect(e.pendingSkill).toEqual({ skillId: "huogong" });
    e.resolveSkill("huogong", undefined, true);
    expect(e.pendingSkill).toBe(null);
    expect(e.activePlayer.heldSkills[0].lastFiredRound).toBeNull();
    // 提交目标城(tileIndex 载荷)→ absorbed
    e.turnPhase = "AwaitingJinnang";
    e.resolveSkill("huogong");
    e.resolveSkill("huogong", [tileIndex]);
    const h = e.players[foeSeat].properties.find((x) => x.propertyId === propertyId)!;
    expect(h.defense).toBe(fullDefenseOf(2) - 10); // 30→20 纯扣防
    expect(h.level).toBe(2); // 不降级
    expect(e.activePlayer.heldSkills[0].lastFiredRound).toBe(e.round); // 发动记冷却
    const line = e.log.find((l) => l.detail.includes("skillFireCity"));
    expect(line?.brief).toContain("主动技【火攻】");
    expect(line?.brief).toContain(`「${e.board.at(tileIndex).name}」`);
    expect(line?.brief).toContain("防御值降至 20");
    // 冷却在账:冷却期灰置报剩余轮数,过 5 轮复活
    e.turnPhase = "AwaitingJinnang";
    e.round += 4;
    const cd = skillOpt(e, "huogong");
    expect(cd?.available).toBe(false);
    expect(cd?.reason).toContain("冷却");
    e.round += 1;
    expect(skillOpt(e, "huogong")?.available).toBe(true);
  });

  it("火攻打空防御并降级时触发一次城池受损", () => {
    const e = prepared();
    armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const { propertyId, tileIndex } = grantCityNear(e, foeSeat, 3, e.players[me].position);
    setDefense(e, foeSeat, propertyId, 1); // 3 级城防御压到 1:一烧归零
    placePlayer(e, me, tileIndex);
    const dispatched = recordMomentKinds(e);
    e.resolveSkill("huogong");
    e.resolveSkill("huogong", [tileIndex]);
    const h = e.players[foeSeat].properties.find((x) => x.propertyId === propertyId)!;
    expect(h.level).toBe(2); // 归零降 1 级
    expect(h.defense).toBe(fullDefenseOf(2)); // 回满新等级满值
    const line = e.log.find((l) => l.detail.includes("skillFireCity"));
    expect(line?.brief).toContain("城防降为 2 级");
    expect(dispatched.filter((m) => m === "PropertyDemolished" || m === "PropertyLost")).toEqual([
      "PropertyDemolished",
    ]);
  });

  it("activeSkillIntent 打分链(统一原则):等级最高→购价最高→tileIndex 小;无合法城不出技", () => {
    const e = prepared();
    armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const anchor = e.players[me].position;
    const low = grantCityNear(e, foeSeat, 2, anchor);
    const highA = grantCityNear(e, foeSeat, 3, anchor);
    const highB = grantCityNear(e, foeSeat, 3, anchor);
    // 等级最高:两个 3 级候选胜出,低级城垫底
    const intent = activeSkillIntent(e, "huogong");
    expect(intent.use).toBe(true);
    expect(intent.targets!.indexOf(low.tileIndex)).toBeGreaterThan(
      intent.targets!.indexOf(highA.tileIndex),
    );
    expect(intent.targets!.indexOf(low.tileIndex)).toBeGreaterThan(
      intent.targets!.indexOf(highB.tileIndex),
    );
    // 平手取购价最高(目录现读),再平手取 tileIndex 小
    const price = (pid: string) => e.catalog.get(pid)!.purchasePrice;
    const expected =
      price(highA.propertyId) !== price(highB.propertyId)
        ? price(highA.propertyId) > price(highB.propertyId)
          ? highA
          : highB
        : highA.tileIndex < highB.tileIndex
          ? highA
          : highB;
    expect(intent.targets![0]).toBe(expected.tileIndex);
    // 无合法城不出技(唯一敌城在射程外)
    const e2 = prepared();
    armSkill(e2, "huogong");
    placePlayer(
      e2,
      e2.activeIndex,
      (e2.players[1 - e2.activeIndex].capitalIndex + 6) % e2.board.count,
    );
    expect(activeSkillIntent(e2, "huogong")).toEqual({ use: false, targets: [] });
  });

  it("strategy:bot 同 seed 定向出技——择射程内最高级城;无合法城不出技(与人类同参数,#580 行为单源)", () => {
    const seats = (guohao: string): SeatConfig[] => [
      { name: "A", isBot: true, guohao },
      { name: "B", isBot: true, guohao: "蜀" },
    ];
    const e = prepared(42, seats("魏"));
    if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null);
    armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    const anchor = e.players[me].position;
    const low = grantCityNear(e, foeSeat, 2, anchor, 4);
    const high = grantCityNear(e, foeSeat, 3, anchor, 5);
    botAct(e);
    expect(
      e.players[foeSeat].properties.find((h) => h.propertyId === high.propertyId)?.defense,
    ).toBe(fullDefenseOf(3) - 10); // 最高级城挨烧，3 级防御 20→10
    expect(
      e.players[foeSeat].properties.find((h) => h.propertyId === low.propertyId)?.defense,
    ).toBe(fullDefenseOf(2)); // 低级城未动
    expect(e.activePlayer.heldSkills[0].lastFiredRound).toBe(e.round);
    expect(e.turnPhase).toBe("Roll");
    // 唯一敌城在射程外:不出技,收卷进 Roll,零冷却账
    const e2 = prepared(42, seats("吴"));
    if (e2.turnPhase === "AwaitingJinnang") e2.resolveJinnang(null);
    armSkill(e2, "huogong");
    placePlayer(
      e2,
      e2.activeIndex,
      (e2.players[1 - e2.activeIndex].capitalIndex + 6) % e2.board.count,
    );
    botAct(e2);
    expect(e2.turnPhase).toBe("Roll");
    expect(e2.activePlayer.heldSkills[0].lastFiredRound).toBeNull();
  });

  it("bot 与人类同规则:火攻可指定并攻陷 1 级敌城", () => {
    const e = prepared(42, [
      { name: "A", isBot: true },
      { name: "B", isBot: true },
    ]);
    const user = armSkill(e, "huogong");
    const me = e.activeIndex;
    const foeSeat = 1 - me;
    placePlayer(e, me, (e.players[foeSeat].capitalIndex + 10) % e.board.count);
    const { propertyId, tileIndex } = grantCityNear(e, foeSeat, 1, user.position, 0);
    setDefense(e, foeSeat, propertyId, 1);
    expect(activeSkillIntent(e, "huogong")).toEqual({ use: true, targets: [tileIndex] });
    botAct(e);
    expect(e.findOwner(propertyId)).toBe(user);
    expect(user.heldSkills[0].lastFiredRound).toBe(e.round);
  });
});

describe("全场技能目录", () => {
  it("钉1:技 id 全局唯一(SKILLS 表自证,被动+主动同表)", () => {
    expect(new Set(SKILLS.map((s) => s.id)).size).toBe(SKILLS.length);
  });

  it("每技 name/desc 非空(#358 技必有名;#604 技必有描述——技能公示/卡面/全览弹框的数据依赖)", () => {
    for (const s of SKILLS) {
      expect(s.name.length, `${s.id} name 空`).toBeGreaterThan(0);
      expect(s.desc.length, `${s.id} desc 空`).toBeGreaterThan(0);
    }
  });
});
