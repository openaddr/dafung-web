// 城池防御值的恢复与伤害结算及持有期初态。见 ADR-0070。
import type { GameEngine } from "./authority";
import { tileIndexOfProperty } from "./board";
import {
  planCapitalConquest,
  planCityConquest,
  type CapitalCashLoss,
  type CitySuccession,
  type ConquestBoard,
} from "./city-conquest";
import {
  formatCityDamageLoss,
  formatCityShieldChange,
  planCityDamageReward,
  rankingAfterDamage,
  type CityDamageImpact,
  type CityDamageOrigin,
  type CityReward,
} from "./city-damage";
import { INITIAL_CITY_LEVEL, MAX_CITY_LEVEL } from "./constants";
import { shieldAfterDamage, shieldAfterFortification, shieldPointsOf } from "./city-shield";
import type { PropertyDef } from "./economy";
import { emitGameEvent, type PropertyShieldChangedBody } from "./game-events";
import { recordMatchCityAttack, recordMatchCityBlock } from "./match-statistics";
import { holdingRecordOf } from "./player-record";
import { findHolding } from "./player";
import type { CityBurning, Player, PropertyHolding } from "./model";
import { isTriggerSkill, skillById, skillCooldownLeft } from "./skills";
import { trendDamageBonus } from "./world-trend";

/** 1–4 级满防。等级越低，城防越厚。 */
const DEFENSE_BY_LEVEL = [40, 30, 20, 10] as const;
const FIRE_MARKS_PER_IGNITION = 3;
export const CITY_BURN_DAMAGE = 1;

/** 该等级的防御满值(等级越界响亮抛错)。 */
export function fullDefenseOf(level: number): number {
  const full = DEFENSE_BY_LEVEL[level - INITIAL_CITY_LEVEL];
  if (full == null)
    throw new Error(
      `fullDefenseOf:城池等级 ${level} 越出满值表(${INITIAL_CITY_LEVEL}..${MAX_CITY_LEVEL}),防御值无定义`,
    );
  return full;
}

/** 升级继承当前防御，超出新上限的部分舍去。 */
export function defenseAfterUpgrade(current: number, nextLevel: number) {
  const fullDefense = fullDefenseOf(nextLevel);
  return { defense: Math.min(current, fullDefense), fullDefense };
}

/** 战报按实际升级结果显示防御值。 */
export function formatCityUpgrade({
  level,
  defense,
}: Pick<PropertyHolding, "level" | "defense">): string {
  return `升至 ${level} 级，防御 ${defense}/${fullDefenseOf(level)}`;
}

/** 回到当前等级满防并清除异常。 */
export function resetToFull(h: PropertyHolding): void {
  h.defense = fullDefenseOf(h.level);
  h.burning = null;
}

/** 易主后开启新的持有期。 */
export function resetTransferredHolding(h: PropertyHolding): void {
  resetToFull(h);
  delete h.shield;
  h.damageRanking = [];
}

export function createPropertyHolding(def: PropertyDef, level: number): PropertyHolding {
  return {
    propertyId: def.id,
    group: def.group,
    level,
    maxLevel: def.maxLevel,
    defense: fullDefenseOf(level),
    burning: null,
    damageRanking: [],
  };
}

/** 草选和实际恢复均以本级满防为限。 */
export function defenseAfterRecovery(
  { level, defense }: Pick<PropertyHolding, "level" | "defense">,
  amount: number,
): number {
  return Math.min(fullDefenseOf(level), defense + amount);
}

/** 恢复以当前等级的满防为限，返回实际恢复量。 */
export function restoreCityDefense(
  g: GameEngine,
  ownerSeat: number,
  holding: PropertyHolding,
  amount: number,
): number {
  if (!Number.isInteger(amount) || amount <= 0)
    throw new Error(`restoreCityDefense:恢复量须为正整数(收到 ${amount})`);
  if (holding.defense === 0)
    throw new Error(`restoreCityDefense:零防御都城 ${holding.propertyId} 须由城主回城恢复`);
  const defense = defenseAfterRecovery(holding, amount);
  return applyDefenseRestoration(g, ownerSeat, holding, defense);
}

/** 城主回到打空的都城后回满防，并开始新的伤害累计。 */
export function restoreCapitalDefense(
  g: GameEngine,
  ownerSeat: number,
  holding: PropertyHolding,
): number {
  if (holding.level !== INITIAL_CITY_LEVEL || holding.defense !== 0)
    throw new Error(`restoreCapitalDefense:城 ${holding.propertyId} 不是 1 级零防都城`);
  return applyDefenseRestoration(g, ownerSeat, holding, fullDefenseOf(INITIAL_CITY_LEVEL), []);
}

function applyDefenseRestoration(
  g: GameEngine,
  ownerSeat: number,
  holding: PropertyHolding,
  defense: number,
  damageRanking?: PropertyHolding["damageRanking"],
): number {
  const delta = defense - holding.defense;
  if (delta <= 0) throw new Error(`restoreCityDefense:城 ${holding.propertyId} 防御值已满`);
  holding.defense = defense;
  if (damageRanking !== undefined) holding.damageRanking = damageRanking;
  emitGameEvent(g, ownerSeat, {
    kind: "propertyDefenseRestored",
    level: holding.level,
    shieldPoints: shieldPointsOf(holding.shield),
    burning: holding.burning,
    propertyId: holding.propertyId,
    defense,
    delta,
    ...(damageRanking !== undefined && { damageRanking }),
  });
  return delta;
}

/** 临阵磨枪的加成可叠加，持续到当前行动者的实际回合收尾。 */
export function setCityDamageBonus(g: GameEngine, bonus: number): void {
  g.cityDamageBonus = bonus;
  emitGameEvent(g, g.activeIndex, { kind: "cityDamageBonusChanged", bonus });
}

export function grantCityShield(
  g: GameEngine,
  ownerSeat: number,
  holding: PropertyHolding,
  amount: number,
) {
  const shield = shieldAfterFortification(holding.shield, amount, g.round);
  holding.shield = shield;
  const change = {
    kind: "propertyShieldChanged",
    propertyId: holding.propertyId,
    reason: "granted",
    amount,
    shield,
  } satisfies PropertyShieldChangedBody;
  emitGameEvent(g, ownerSeat, change);
  return change;
}

/** 只清除到期的余盾，离开持有期才清除全部批次。 */
export function clearCityShield(
  g: GameEngine,
  ownerSeat: number,
  holding: PropertyHolding,
  reason: "expired" | "ownershipChanged",
): void {
  const shield = holding.shield;
  if (shield === undefined) return;
  const remaining =
    reason === "expired" ? shield.filter((batch) => batch.expiresRound > g.round) : [];
  if (remaining.length === 0) delete holding.shield;
  else holding.shield = remaining;
  const balance = shieldPointsOf(remaining);
  const change: PropertyShieldChangedBody = {
    kind: "propertyShieldChanged",
    propertyId: holding.propertyId,
    amount: shieldPointsOf(shield) - balance,
    ...(reason === "expired"
      ? { reason, shield: remaining.length === 0 ? null : remaining }
      : { reason, shield: null }),
  };
  emitGameEvent(g, ownerSeat, change);
  const owner = g.players[ownerSeat];
  const name = g.board.at(tileIndexOfProperty(g.board, holding.propertyId)).name;
  g.logEvent(
    "system",
    owner.guohao,
    `${owner.guohao} 的「${name}」${formatCityShieldChange(change)}`,
    `cityShieldChanged prop=${holding.propertyId} owner=${owner.id} reason=${reason} amount=${change.amount} shield=${balance}`,
  );
}

/** 常规座次轮到城主时处理到期点，包括跳过的席位。 */
export function expireCityShields(g: GameEngine, ownerSeat: number): void {
  for (const holding of g.players[ownerSeat].properties) {
    if (holding.shield !== undefined && holding.shield[0].expiresRound <= g.round)
      clearCityShield(g, ownerSeat, holding, "expired");
  }
}

/** 燃烧计时独立变化时同步城池状态，seat 为当前城主。 */
export function setCityBurning(
  g: GameEngine,
  ownerSeat: number,
  holding: PropertyHolding,
  burning: CityBurning | null,
): void {
  const previous = holding.burning;
  if (previous === null) throw new Error(`城池没有可推进或清除的燃烧：${holding.propertyId}`);
  holding.burning = burning;
  emitGameEvent(g, ownerSeat, {
    kind: "propertyBurningChanged",
    propertyId: holding.propertyId,
    ...(burning === null ? { burning, cleared: previous } : { burning }),
  });
}

/** 调用侧根据结果派发城损时机。打空都城仍为 absorbed。 */
export type CityDamageOutcome =
  | { kind: "demolished"; propertyId: string; tileIndex: number }
  | {
      kind: "lost";
      propertyId: string;
      tileIndex: number;
      toSeat: number | null;
      succession: CitySuccession;
    }
  | { kind: "absorbed"; propertyId: string; tileIndex: number };

interface CityDamageLoss {
  shieldLoss: number;
  /** 本击跨越各级的实际扣防之和。 */
  defenseLoss: number;
  levelsLost: number;
  /** 降级和击穿结清后、交接给新城主前的防御值。 */
  remainingDefense: number;
}

export interface CityDamageSettlement extends CityDamageLoss {
  outcome: CityDamageOutcome;
  /** 防御值实际受损时才形成城损。 */
  impact: CityDamageImpact | null;
  capitalCashLoss: CapitalCashLoss | null;
  rewards: CityReward[];
}

type DirectFire = Extract<CityDamageOrigin, "fireBlast" | "fireWall">;
type OrdinaryCityDamage = Extract<CityDamageOrigin, "normal" | "jinnang">;

type CityDamageSource =
  | { kind: OrdinaryCityDamage; player: Player | null }
  | { kind: DirectFire; player: Player }
  | { kind: "burning"; player: Player; burning: CityBurning };

/** 护盾只扣一次。当前等级的待扣防御值交给空城计，余量待破防后再结算。 */
function pendingCityDamage(
  { defense, shield }: Pick<PropertyHolding, "defense" | "shield">,
  damage: number,
  bonus: number,
) {
  const total = damage + bonus;
  const shieldLoss = Math.min(shieldPointsOf(shield), total);
  const defenseLoss = Math.min(total - shieldLoss, defense);
  return { shieldLoss, defenseLoss, overflow: total - shieldLoss - defenseLoss };
}

/** 破防才降级，恰好打空时新等级满防。一级攻陷后余量作废。 */
function resolveCityDamageLoss(
  { level, defense }: Pick<PropertyHolding, "level" | "defense">,
  { shieldLoss, defenseLoss, overflow }: ReturnType<typeof pendingCityDamage>,
): CityDamageLoss {
  let remainingDefense = defense - defenseLoss;
  let levelsLost = 0;
  while (remainingDefense === 0 && level - levelsLost > INITIAL_CITY_LEVEL) {
    levelsLost++;
    const full = fullDefenseOf(level - levelsLost);
    const pierced = Math.min(full, overflow);
    remainingDefense = full - pierced;
    defenseLoss += pierced;
    overflow -= pierced;
  }
  return { shieldLoss, defenseLoss, levelsLost, remainingDefense };
}

function threatensLastDefense(
  defense: number,
  defenseLoss: number,
  ownerSeat: number,
  sourceSeat: number | null,
) {
  return sourceSeat !== null && sourceSeat !== ownerSeat && defense > 0 && defenseLoss === defense;
}

export function cityProtectionCooldown(): number {
  const skill = skillById("kongchengji");
  if (!isTriggerSkill(skill) || skill.cooldown === undefined) throw new Error("空城计缺少恢复周期");
  return skill.cooldown;
}

interface SiegePosition extends Pick<GameEngine, "round" | "activeIndex" | "cityDamageBonus"> {
  players: readonly Pick<Player, "heldSkills">[];
}

/** 按公开持技预估本击，连营按城主共用一次保城机会。 */
export function estimateCityDamageLoss(
  city: Pick<PropertyHolding, "level" | "defense" | "shield"> & { seat: number },
  damage: number,
  { round, activeIndex, cityDamageBonus, players }: SiegePosition,
  protectionUsed: boolean,
) {
  const pending = pendingCityDamage(city, damage, cityDamageBonus);
  let saved = false;
  if (
    !protectionUsed &&
    threatensLastDefense(city.defense, pending.defenseLoss, city.seat, activeIndex)
  ) {
    const held = players[city.seat].heldSkills.find(({ skillId }) => skillId === "kongchengji");
    if (
      held !== undefined &&
      skillCooldownLeft(round, held.lastFiredRound, cityProtectionCooldown()) === 0
    ) {
      pending.defenseLoss--;
      saved = true;
    }
  }
  return { ...resolveCityDamageLoss(city, pending), protected: saved };
}

/** 单城草选显示击穿后的余防。 */
export function defenseAfterSiege(
  city: Pick<PropertyHolding, "level" | "defense" | "shield"> & { seat: number },
  damage: number,
  position: SiegePosition,
) {
  return estimateCityDamageLoss(city, damage, position, false).remainingDefense;
}

/** 保城结清后的实扣决定本击记榜、降级、接城与分银。预估和实际结算共用。 */
export function planCityDamage(
  g: ConquestBoard,
  ownerSeat: number,
  city: Pick<PropertyHolding, "propertyId" | "defense" | "damageRanking">,
  tileIndex: number,
  sourceSeat: number | null,
  { shieldLoss, defenseLoss, levelsLost, remainingDefense }: CityDamageLoss,
) {
  const { propertyId, defense } = city;
  const attackerSeat =
    sourceSeat !== null && sourceSeat !== ownerSeat && !g.players[sourceSeat].isBankrupt
      ? sourceSeat
      : null;
  const actualDamage = shieldLoss + defenseLoss;
  const damageRanking =
    attackerSeat !== null && actualDamage > 0
      ? rankingAfterDamage(city.damageRanking, attackerSeat, actualDamage)
      : city.damageRanking;
  const rewards: CityReward[] = [];
  if (attackerSeat !== null && defenseLoss > 0)
    rewards.push(planCityDamageReward(g, attackerSeat, tileIndex, defenseLoss));

  let impact: CityDamageImpact | null = defenseLoss > 0 ? "hit" : null;
  let outcome: CityDamageOutcome = { kind: "absorbed", propertyId, tileIndex };
  let capitalCashLoss: CapitalCashLoss | null = null;
  if (defense > 0 && remainingDefense === 0) {
    if (tileIndex === g.players[ownerSeat].capitalIndex) {
      impact = "capitalBreached";
      const capital = planCapitalConquest(g, ownerSeat, damageRanking, tileIndex);
      capitalCashLoss = capital.cashLoss;
      rewards.push(...capital.rewards);
    } else {
      impact = "conquest";
      const {
        toSeat,
        succession,
        rewards: shares,
      } = planCityConquest(g, ownerSeat, damageRanking, attackerSeat, tileIndex);
      outcome = { kind: "lost", propertyId, tileIndex, toSeat, succession };
      rewards.push(...shares);
    }
  } else if (levelsLost > 0) {
    impact = "demolished";
    outcome = { kind: "demolished", propertyId, tileIndex };
  }
  const settlement: CityDamageSettlement = {
    outcome,
    shieldLoss,
    defenseLoss,
    levelsLost,
    remainingDefense,
    impact,
    capitalCashLoss,
    rewards,
  };
  return { settlement, damageRanking };
}

/** 结算承伤和归属，计算攻陷扣款与奖励。调用侧续接银两和城损时机。 */
export function applyCityDamage(
  g: GameEngine,
  victim: Player,
  propertyId: string,
  damage: number,
  source: Player | null,
  origin: OrdinaryCityDamage = "normal",
): CityDamageSettlement {
  return settleCityDamage(g, victim, propertyId, damage, { kind: origin, player: source });
}

/** 火攻与火烧连营共用，原等级仍有防御值时施加或续燃烧。 */
export function applyDirectFireDamage(
  g: GameEngine,
  victim: Player,
  propertyId: string,
  damage: number,
  source: Player,
  kind: DirectFire,
): CityDamageSettlement {
  return settleCityDamage(g, victim, propertyId, damage, { kind, player: source });
}

/** 伤害与消耗标记一同落账，银两及其时机由回合收尾逐笔结清。 */
export function settleBurningDamage(
  g: GameEngine,
  victim: Player,
  propertyId: string,
  burning: CityBurning,
): CityDamageSettlement {
  const source = g.players[burning.sourceSeat];
  const settlement = settleCityDamage(g, victim, propertyId, CITY_BURN_DAMAGE, {
    kind: "burning",
    player: source,
    burning,
  });
  const { impact, outcome, shieldLoss, defenseLoss } = settlement;
  const { name } = g.board.at(outcome.tileIndex);
  const result =
    burning.marks === 1 && (impact === "hit" || impact === null) ? "燃烧结束" : "燃烧到期";
  g.logEvent(
    "system",
    victim.guohao,
    `${victim.guohao} 的「${name}」${result}，${formatCityDamageLoss(settlement)}`,
    `cityBurningTick prop=${propertyId} victim=${victim.id} source=${source.id} marks=${burning.marks} shieldLoss=${shieldLoss} defenseLoss=${defenseLoss}`,
  );
  return settlement;
}

/** 按实际扣盾和扣防记榜，按实际扣防发即时奖励。 */
function settleCityDamage(
  g: GameEngine,
  victim: Player,
  propertyId: string,
  damage: number,
  damageSource: CityDamageSource,
): CityDamageSettlement {
  if (!Number.isInteger(damage) || damage <= 0)
    throw new Error(`applyCityDamage:城池伤害须为正整数(收到 ${damage})`);
  const h = findHolding(victim, propertyId);
  if (h == null) throw new Error(`applyCityDamage:城 ${propertyId} 不在 ${victim.guohao} 名下`);
  const ownerSeat = g.players.indexOf(victim);
  const tileIndex = tileIndexOfProperty(g.board, propertyId);
  const isCapital = tileIndex === victim.capitalIndex;
  const {
    level: previousLevel,
    defense: previousDefense,
    shield: previousShield,
    burning: previousBurning,
  } = h;
  const source = damageSource.player;
  const sourceSeat = source === null ? null : g.players.indexOf(source);
  const publishDamage = (
    shieldLoss: number,
    defenseLoss: number,
    impact: CityDamageImpact | null,
    trendBonus: number,
  ) =>
    emitGameEvent(g, ownerSeat, {
      kind: "propertyDamaged",
      sourceSeat,
      previousBurning,
      propertyId,
      previousLevel,
      previousDefense,
      level: h.level,
      defense: h.defense,
      shield: h.shield === undefined ? null : h.shield,
      shieldLoss,
      defenseLoss,
      ...(trendBonus > 0 && { trendBonus }),
      impact,
      origin: damageSource.kind,
      ...(damageSource.kind === "fireWall" && { fireWallSeq: g.fireWallSeq }),
      burning: h.burning,
      damageRanking: h.damageRanking,
    });
  if (h.defense === 0) {
    if (h.level !== INITIAL_CITY_LEVEL || !isCapital)
      throw new Error(
        `applyCityDamage:城 ${propertyId} 防御为 0 但非打空都城(等级=${h.level},都城=${isCapital})`,
      );
    // 单城火攻以这座都城的零实扣回执收尾。火烧连营仍按整张牌结算。
    if (damageSource.kind === "fireBlast") publishDamage(0, 0, null, 0);
    return {
      outcome: { kind: "absorbed", propertyId, tileIndex },
      shieldLoss: 0,
      defenseLoss: 0,
      levelsLost: 0,
      remainingDefense: 0,
      impact: null,
      capitalCashLoss: null,
      rewards: [],
    };
  }
  const turnBonus = source === g.activePlayer ? g.cityDamageBonus : 0;
  const bonus = turnBonus + trendDamageBonus(g.trend, damageSource.kind);
  const pendingDamage = pendingCityDamage(h, damage, bonus);
  const { shieldLoss } = pendingDamage;
  if (previousShield !== undefined) {
    const remaining = shieldAfterDamage(previousShield, shieldLoss);
    if (remaining === undefined) delete h.shield;
    else h.shield = remaining;
  }
  if (
    damageSource.kind !== "normal" &&
    threatensLastDefense(h.defense, pendingDamage.defenseLoss, ownerSeat, sourceSeat)
  )
    g.dispatchMoment("PropertyThreatened", {
      subject: ownerSeat,
      propertyId,
      tileIndex,
      pendingDamage,
    });
  const { settlement, damageRanking } = planCityDamage(
    g,
    ownerSeat,
    h,
    tileIndex,
    sourceSeat,
    resolveCityDamageLoss(h, pendingDamage),
  );
  const { defenseLoss, impact, outcome } = settlement;
  const burning = damageSource.kind === "burning" ? damageSource.burning : null;
  const remainingBurning =
    burning === null || burning.marks === 1
      ? null
      : { ...burning, marks: burning.marks - 1, progress: 0 };
  if (burning !== null) {
    emitGameEvent(g, ownerSeat, {
      kind: "propertyBurningTicked",
      propertyId,
      marks: burning.marks,
      actualDamage: defenseLoss,
      shieldLoss,
    });
  }
  h.level -= settlement.levelsLost;
  h.defense = settlement.remainingDefense;
  if (settlement.levelsLost > 0 || h.defense === 0) {
    h.burning = null;
  } else if (damageSource.kind === "fireBlast" || damageSource.kind === "fireWall") {
    const sourceSeat = g.players.indexOf(damageSource.player);
    h.burning =
      previousBurning === null
        ? { sourceSeat, marks: FIRE_MARKS_PER_IGNITION, progress: 0, ignitedTurn: g.turnNumber }
        : {
            ...previousBurning,
            sourceSeat,
            marks: previousBurning.marks + FIRE_MARKS_PER_IGNITION,
          };
  } else if (burning !== null) {
    h.burning = remainingBurning;
  }
  h.damageRanking = damageRanking;
  if (shieldLoss > 0) recordMatchCityBlock(g, ownerSeat, shieldLoss);
  if (impact !== null) recordMatchCityAttack(g, ownerSeat, sourceSeat, settlement);
  // 临阵磨枪先计入本击。余防不足或空城计保住最后一点时，只报真正多扣的部分。
  const trendBonus = Math.max(0, shieldLoss + defenseLoss - damage - turnBonus);
  publishDamage(shieldLoss, defenseLoss, impact, trendBonus);

  if (outcome.kind === "lost") {
    const newOwner = outcome.toSeat === null ? null : g.players[outcome.toSeat];
    victim.properties.splice(victim.properties.indexOf(h), 1);
    if (newOwner !== null) {
      resetTransferredHolding(h);
      newOwner.properties.push(h);
    }
    emitGameEvent(g, ownerSeat, {
      kind: "assetTransferred",
      propertyId,
      toSeat: outcome.toSeat,
      holding: newOwner === null ? null : holdingRecordOf(h),
      conquest: damageSource.kind,
      succession: outcome.succession,
    });
  }

  return settlement;
}
