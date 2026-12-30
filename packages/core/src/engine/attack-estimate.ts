import type { GameEngine } from "./authority";
import { tileIndexOfProperty } from "./board";
import { fireWallArea } from "./choices";
import { CITY_BURN_TURNS } from "./constants";
import { CITY_BURN_DAMAGE, estimateCityDamageLoss, planCityDamage } from "./defense";
import type { JinnangEffect } from "./jinnang";
import { cashAfterGain } from "./money";
import type { PublicPlayerRecord } from "./player-record";
import { skillIncome, type ActiveSkillDef } from "./skills";
import { expansionRewardOf } from "./trend-expansion";
import { trendDamageBonus, type PublicTrend, type WorldTrend } from "./world-trend";

interface AttackPosition extends Pick<
  GameEngine,
  "board" | "catalog" | "activeIndex" | "round" | "cityDamageBonus" | "targetNetWorth"
> {
  players: readonly Pick<
    PublicPlayerRecord,
    "cash" | "capitalIndex" | "position" | "isBankrupt" | "properties" | "heldSkills"
  >[];
  trend: PublicTrend | WorldTrend | null;
}

export type CityAttack =
  | Extract<JinnangEffect, { kind: "cityDamage" | "fireWall" }>
  | Extract<ActiveSkillDef, { kind: "fireBlast" }>;

/** 选城前的牌面与选城后的逐城预估共用基础伤害和东风加成。 */
export function cityAttackDamage(attack: CityAttack, trend: AttackPosition["trend"]) {
  const origin = attack.kind === "cityDamage" ? "jinnang" : attack.kind;
  const base = attack.kind === "fireBlast" ? attack.params.damage : attack.damage;
  return { origin, base, wind: trendDamageBonus(trend, origin) };
}

function attackedCity(g: AttackPosition, tileIndex: number) {
  const { propertyId } = g.board.at(tileIndex);
  for (const [ownerSeat, owner] of g.players.entries()) {
    const city = owner.properties.find((h) => h.propertyId === propertyId);
    if (city !== undefined) return { city, ownerSeat };
  }
  throw new Error(`预估攻城：${propertyId} 无主`);
}

/** 只计算已选合法目标在本击生效时的公开收支，不预测应答或回合收尾。 */
export function estimateAttack(
  g: AttackPosition,
  attack: CityAttack,
  tileIndex: number,
  cityDamageBonus = g.cityDamageBonus,
) {
  const area = attack.kind === "fireWall" ? fireWallArea(g, g.activeIndex, tileIndex) : null;
  const targets = (area === null ? [tileIndex] : area.affectedTiles).map((index) => ({
    index,
    sourceSeat: g.activeIndex,
    ...attackedCity(g, index),
  }));
  const { base, wind } = cityAttackDamage(attack, g.trend);
  const announced =
    attack.kind === "fireBlast" ? [] : area === null ? [targets[0].ownerSeat] : area.announcedSeats;
  return estimateHits(g, targets, base + wind, cityDamageBonus, announced);
}

/** 同批到期的他席燃烧也会耗掉空城计或改变后续分银，按实际结算顺序整批比较。 */
export function estimateDueBurning(g: GameEngine, extraBonus: number) {
  const targets = g.players.flatMap((owner, ownerSeat) =>
    owner.properties.flatMap((city) => {
      const { burning } = city;
      if (
        burning === null ||
        burning.ignitedTurn >= g.turnNumber ||
        burning.progress + 1 < CITY_BURN_TURNS
      )
        return [];
      return [
        {
          index: tileIndexOfProperty(g.board, city.propertyId),
          city,
          ownerSeat,
          sourceSeat: burning.sourceSeat,
        },
      ];
    }),
  );
  if (!targets.some(({ sourceSeat }) => sourceSeat === g.activeIndex)) return null;
  targets.sort((a, b) => a.index - b.index);
  const damage = CITY_BURN_DAMAGE + trendDamageBonus(g.trend, "burning");
  return {
    current: estimateHits(g, targets, damage, g.cityDamageBonus, []),
    boosted: estimateHits(g, targets, damage, g.cityDamageBonus + extraBonus, []),
  };
}

function estimateHits(
  g: AttackPosition,
  targets: (ReturnType<typeof attackedCity> & { index: number; sourceSeat: number })[],
  damage: number,
  cityDamageBonus: number,
  announced: number[],
) {
  const { board, catalog, activeIndex } = g;
  // 只复制各席的公开结算字段。前一城实收会改变后一座都城失守时的现金。
  const players = g.players.map(({ cash, capitalIndex, isBankrupt }) => ({
    cash,
    capitalIndex,
    isBankrupt,
  }));
  const position = { board, catalog, activeIndex, players };
  for (const seat of announced) {
    if (seat !== activeIndex) players[seat].cash += skillIncome(g, seat, "chubianbujing");
  }
  const protectedSeats = new Set<number>();
  const profitSeats = new Set<number>();
  const expandedSeats = new Set<number>();
  const cities = targets.map(({ index, city, ownerSeat, sourceSeat }) => {
    const loss = estimateCityDamageLoss(
      { ...city, seat: ownerSeat },
      damage,
      {
        round: g.round,
        players: g.players,
        activeIndex: sourceSeat,
        cityDamageBonus: sourceSeat === activeIndex ? cityDamageBonus : 0,
      },
      protectedSeats.has(ownerSeat),
    );
    if (loss.protected) protectedSeats.add(ownerSeat);
    const { settlement, damageRanking } = planCityDamage(
      position,
      ownerSeat,
      city,
      index,
      sourceSeat,
      loss,
    );
    if (settlement.capitalCashLoss !== null) {
      players[ownerSeat].cash -= settlement.capitalCashLoss.amount;
      for (const [seat, player] of players.entries()) {
        if (player.isBankrupt || seat === ownerSeat || profitSeats.has(seat)) continue;
        player.cash += skillIncome(g, seat, "yuli");
        profitSeats.add(seat);
      }
    }
    for (const { seat, amount, description } of settlement.rewards) {
      players[seat].cash = cashAfterGain(players[seat].cash, amount, description);
    }
    const { outcome } = settlement;
    if (outcome.kind === "lost" && outcome.toSeat !== null && !expandedSeats.has(outcome.toSeat)) {
      const reward = expansionRewardOf(g.trend, outcome.toSeat, outcome.propertyId);
      if (reward !== null) {
        const receiver = players[outcome.toSeat];
        receiver.cash = cashAfterGain(receiver.cash, reward.amount, "开疆拓土");
        expandedSeats.add(outcome.toSeat);
      }
    }
    return {
      ownerSeat,
      level: city.level,
      protected: loss.protected,
      ...settlement,
      damageRanking,
    };
  });
  const cashAfter = players.map((p) => p.cash);
  const reached = players.flatMap(({ cash, isBankrupt }, seat) =>
    !isBankrupt && cash >= g.targetNetWorth ? [seat] : [],
  );
  return { cities, cashAfter, reached };
}
