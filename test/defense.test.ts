// 城池持有、升级、受击与快照恢复时的防御值。
import { describe, it, expect } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { settleCityDamageMoments } from "@dafung/core/engine/city-damage-moments";
import { applyCityDamage, fullDefenseOf, resetToFull } from "@dafung/core/engine/defense";
import { buy } from "@dafung/core/engine/economy";
import { findHolding } from "@dafung/core/engine/player";
import { serializeGame, restoreGameSnapshot } from "@dafung/core/engine/snapshot";
import {
  applyPlant,
  armLanding,
  armPhase,
  armVisitor,
  giveTreasure,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { freeProperty } from "./city-route";
import { makeEngine, prepareRoll } from "./guanzhong-opening";
import { momentSequence, recordMomentCtx } from "./moment-trace";
import { MAP } from "./../scripts/engine-helpers";

/** seat 的都城 propertyId(入局后恒有)。 */
function capitalId(e: GameEngine, seat: number): string {
  return e.board.at(e.players[seat].capitalIndex).propertyId!;
}

describe("1–4 级满防", () => {
  it("满防依次为 40、30、20、10，越界等级抛错", () => {
    expect([1, 2, 3, 4].map(fullDefenseOf)).toEqual([40, 30, 20, 10]);
    expect(() => fullDefenseOf(5)).toThrow();
    expect(() => fullDefenseOf(0)).toThrow();
  });

  it("resetToFull 对越界等级持有行响亮抛错(重置单口不回退)", () => {
    expect(() =>
      resetToFull({
        propertyId: "x",
        group: "a",
        level: 5,
        maxLevel: 4,
        defense: 0,
        burning: null,
        damageRanking: [],
      }),
    ).toThrow();
  });
});

describe("城池初始防御与升级", () => {
  it("购入从 1 级满防起步", () => {
    const p = makeEngine(7).players[0];
    const changan = MAP.catalog.get("prop-changan")!;
    buy(p, changan);
    expect(p.properties[0]).toMatchObject({ level: 1, defense: 40 });
  });

  it.each([
    [21, 20],
    [11, 11],
  ])("城防升级从 2 级的 %i/30 变为 3 级的 %i/20", (before, after) => {
    const e = prepareRoll(7);
    const city = freeProperty(e).def.id;
    const seat = e.activeIndex;
    grantProperty(e, seat, city, 2);
    setDefense(e, seat, city, before);
    placePlayer(e, seat, tileIndexOfProperty(e.board, city));
    armLanding(e, { kind: "OwnProperty", propertyId: city });
    armPhase(e, { turnPhase: "AwaitingDecision" });

    e.upgradeProperty();

    expect(findHolding(e.players[seat], city)).toMatchObject({ level: 3, defense: after });
  });

  it("建都从 1 级满防起步", () => {
    const e = prepareRoll(7);
    for (const p of e.players) {
      const h = p.properties.find((h) => h.propertyId === capitalId(e, e.players.indexOf(p)))!;
      expect(h).toMatchObject({ level: 1, defense: 40 });
    }
  });

  it("grantProperty 按指定等级构造满防城池", () => {
    const e = prepareRoll(7);
    const pid = freeProperty(e).def.id;
    grantProperty(e, 0, pid, 2);
    expect(e.players[0].properties.find((h) => h.propertyId === pid)).toMatchObject({
      level: 2,
      defense: 30,
    });
    expect(() => grantProperty(e, 0, pid, 5)).toThrow(); // 越界等级在满值表处响亮抛错(种不出的状态不静默)
  });

  it("公道买卖成交升级保留受损城池的防御值", () => {
    const e = prepareRoll(1);
    const ownerSeat = e.players.findIndex((p) => p !== e.activePlayer);
    const city = freeProperty(e).def.id;
    grantProperty(e, ownerSeat, city, 1);
    setDefense(e, ownerSeat, city, 3);
    giveTreasure(e, ownerSeat, [{ id: "t0", name: "测试珍宝", level: 1 }]);
    armVisitor(e, city, ownerSeat);
    armPhase(e, { turnPhase: "AwaitingTreasureOwner" });

    e.resolveTreasureOwner({ type: "fair", treasureId: "t0" });

    expect(findHolding(e.players[ownerSeat], city)).toMatchObject({
      level: 2,
      defense: 3,
    });
  });
});

describe("城池伤害结算 applyCityDamage", () => {
  it("纯扣防:伤害被吸收返回 absorbed,防御逐点递减、未归零不降级", () => {
    const e = prepareRoll(7);
    const pid = freeProperty(e).def.id;
    grantProperty(e, 0, pid, 2);
    const { outcome: r } = applyCityDamage(e, e.players[0], pid, 1, null);
    expect(r).toEqual({
      kind: "absorbed",
      propertyId: pid,
      tileIndex: tileIndexOfProperty(MAP.board, pid),
    });
    expect(e.players[0].properties.find((h) => h.propertyId === pid)).toMatchObject({
      level: 2,
      defense: 29,
    });
  });

  it("一击击穿后接着扣新等级的防御，实扣合计记榜并发一次即时奖励", () => {
    const e = prepareRoll(7);
    const pid = freeProperty(e).def.id;
    grantProperty(e, 0, pid, 4);
    const attacker = e.players[1];
    const { outcome, rewards } = applyCityDamage(e, e.players[0], pid, 20, attacker);
    expect(outcome.kind).toBe("demolished");
    expect(e.players[0].properties.find((h) => h.propertyId === pid)).toMatchObject({
      level: 3,
      defense: 10,
      damageRanking: [{ seat: 1, damage: 20 }],
    });
    expect(rewards).toMatchObject([{ seat: 1, amount: 100, reason: "city-damage" }]);
  });

  it("连续击穿至攻陷时逐级触发受损，只算到原城主失城为止", () => {
    const e = prepareRoll(7);
    const pid = freeProperty(e).def.id;
    grantProperty(e, 0, pid, 3);
    setDefense(e, 0, pid, 2);
    const entries = recordMomentCtx(e);
    const hit = applyCityDamage(e, e.players[0], pid, 80, e.players[1]);
    settleCityDamageMoments(e, 0, hit);

    expect(findHolding(e.players[1], pid)).toMatchObject({
      level: 1,
      defense: 40,
      damageRanking: [],
    });
    expect(hit.rewards.filter((r) => r.reason === "city-damage")).toMatchObject([{ amount: 360 }]);
    expect(e.matchStatistics.seats[1].city).toMatchObject({
      dealt: 72,
      downgraded: 2,
      breached: 1,
    });
    expect(momentSequence(entries).filter((m) => m.startsWith("Property"))).toEqual([
      "PropertyDemolished",
      "PropertyDemolished",
      "PropertyLost",
    ]);
  });

  it("1 级非都城防御打空后攻陷，无合格接城者则回无主", () => {
    const e = prepareRoll(7);
    const pid = freeProperty(e).def.id;
    grantProperty(e, 0, pid, 1);
    expect(applyCityDamage(e, e.players[0], pid, 60, null).outcome.kind).toBe("lost");
    expect(e.findOwner(pid)).toBeNull();
    expect(e.gameEvents.find(({ kind }) => kind === "assetTransferred")).toMatchObject({
      seat: 0,
      propertyId: pid,
      toSeat: null,
      holding: null,
    });
  });

  it("1 级都城攻陷后结算一次扣款与奖励，零防御期间仍归原城主", () => {
    const e = prepareRoll(7);
    const pid = capitalId(e, 0);
    const p = e.players[0];
    const attacker = e.players[1];
    setDefense(e, 0, pid, 1);
    setCash(e, 0, 101);
    expect(applyCityDamage(e, p, pid, 4, attacker)).toMatchObject({
      outcome: { kind: "absorbed" },
      impact: "capitalBreached",
      capitalCashLoss: { amount: 50, toTreasury: false },
      rewards: [
        { seat: 1, amount: 5, reason: "city-damage" },
        { seat: 1, amount: 50, reason: "city-conquest-pool" },
      ],
    });
    expect(applyCityDamage(e, p, pid, 5, attacker)).toMatchObject({
      outcome: { kind: "absorbed" },
      defenseLoss: 0,
      capitalCashLoss: null,
      rewards: [],
    });
    expect(p.properties.find((h) => h.propertyId === pid)).toMatchObject({
      level: 1,
      defense: 0,
      damageRanking: [{ seat: 1, damage: 1 }],
    });
    expect(e.findOwner(pid)).toBe(p);
  });

  it("无主城传入即响亮抛错(零兜底:调用侧必须先解析城主)", () => {
    const e = prepareRoll(7);
    const pid = freeProperty(e).def.id;
    expect(() => applyCityDamage(e, e.players[0], pid, 1, null)).toThrow();
  });
});

describe("快照往返(联机/恢复一致)", () => {
  it("defense 入快照行,restore 原样回灌", () => {
    const e = prepareRoll(7);
    const pid = freeProperty(e).def.id;
    grantProperty(e, 0, pid, 1);
    setDefense(e, 0, pid, 2); // 非满值才证明往返的是字段本体而非派生
    const snap: ReturnType<typeof serializeGame> = JSON.parse(JSON.stringify(serializeGame(e)));
    const row = snap.players[0]!.properties.find((h) => h.propertyId === pid)!;
    expect(row).toMatchObject({ level: 1, defense: 2 });
    const e2 = makeEngine(7);
    restoreGameSnapshot(e2, snap);
    expect(e2.players[0].properties.find((h) => h.propertyId === pid)).toMatchObject({
      level: 1,
      defense: 2,
    });
  });
});

describe("种植件 setDefense(布景防御值)", () => {
  it("applyPlant 分发:直写终态;未持有城当场炸(无主城无防御值)", () => {
    const e = prepareRoll(7);
    const pid = capitalId(e, 0);
    applyPlant(e, { kind: "setDefense", seat: 0, propertyId: pid, defense: 1 });
    expect(e.players[0].properties.find((h) => h.propertyId === pid)!.defense).toBe(1);
    expect(() =>
      applyPlant(e, {
        kind: "setDefense",
        seat: 0,
        propertyId: freeProperty(e).def.id,
        defense: 1,
      }),
    ).toThrow();
    expect(() => setDefense(e, 9, pid, 1)).toThrow();
  });
});
