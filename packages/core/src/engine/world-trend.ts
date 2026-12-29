import type { GameEngine } from "./authority";
import type { MapCatalog } from "./board-loader";
import type { CityDamageOrigin } from "./city-damage";
import type { Dice } from "./dice";
import { emitGameEvent } from "./game-events";
import { CITY_MEND_DEFENSE, REINFORCE_DEFENSE } from "./jinnang";
import type { GameSnapshot } from "./snapshot";
import { drawStratagem, validateStratagem, type Stratagem } from "./trend-stratagem";

const EAST_WIND_BONUS = 1;
const HARVEST_BONUS = 1;
const REST_DRAW_COUNT = 3;
const EXPANDED_RAM_RANGE = 4;
const TRADE_DRAW_COUNT = 2;
const EXPANSION_CASH = 500;
const RECOVERY_MULTIPLIER = 2;
const MARCH_BONUS = 1;
const PURSUIT_DRAW_COUNT = 2;

/** 需预告的活动提前一轮公布，也可作为首场。 */
export const WORLD_TRENDS = {
  猛攻时刻: {
    duration: 2,
    announce: true,
    effect: "按敌城损失的护盾和防御值计分",
    description: "每使敌城实际损失 1 点护盾或防御值，积 1 分",
  },
  奇谋百出: {
    duration: 2,
    announce: true,
    effect: "每打出一种不同的锦囊积 1 分",
    description: "活动期间每种锦囊首次打出时积 1 分，包括反应锦囊",
  },
  富甲天下: {
    duration: 2,
    announce: true,
    effect: "比较活动期间现金净增加额",
    description: "从活动开始到结束，比较各席的现金净增加额",
  },
  东风已至: {
    duration: 2,
    announce: true,
    fireBonus: EAST_WIND_BONUS,
    effect: `火焰命中和燃烧伤害 +${EAST_WIND_BONUS}，含己城`,
    description: `火攻、火烧连营每命中一座城，或每次结算燃烧，伤害都增加 ${EAST_WIND_BONUS} 点，包括己城误伤`,
  },
  休养生息: {
    duration: 1,
    announce: true,
    drawCount: REST_DRAW_COUNT,
    effect: `不出「攻」且不发动火攻，轮末最多摸 ${REST_DRAW_COUNT} 张`,
    description: `活动轮未打出「攻」锦囊且未发动火攻者，轮末各摸最多 ${REST_DRAW_COUNT} 张随机锦囊。兵粮寸断属于「攻」，被识破或在额外回合打出也算。牌不足时均分，余牌留用`,
  },
  兵荒马乱: {
    duration: 2,
    announce: true,
    range: EXPANDED_RAM_RANGE,
    effect: `冲车射程扩大到 ${EXPANDED_RAM_RANGE} 格`,
    description: `冲车可攻击沿驿道任一方向 ${EXPANDED_RAM_RANGE} 格内仍有防御值的敌城，伤害不变`,
  },
  百业兴旺: {
    duration: 2,
    announce: true,
    drawCount: TRADE_DRAW_COUNT,
    effect: `公道买卖每成交一笔，卖方最多摸 ${TRADE_DRAW_COUNT} 张锦囊`,
    description: `每笔公道买卖付清并交割珍宝后，卖方额外摸 ${TRADE_DRAW_COUNT} 张随机锦囊，余牌不足时摸完为止。满级城池也适用`,
  },
  开疆拓土: {
    duration: 2,
    announce: true,
    cash: EXPANSION_CASH,
    effect: `首次取得生效时未持有的非都城奖 ${EXPANSION_CASH} 两`,
    description: `买下或在攻陷后接手非都城，若活动开始时该城不属于你，立即获得 ${EXPANSION_CASH} 两。每人限一次，失城不扣回`,
  },
  五谷丰登: {
    duration: 2,
    announce: false,
    drawBonus: HARVEST_BONUS,
    effect: `每个摸牌阶段多摸 ${HARVEST_BONUS} 张`,
    description: `每个摸牌阶段多摸 ${HARVEST_BONUS} 张锦囊，额外回合也有效。兵粮寸断仍跳过整个摸牌阶段`,
  },
  锦囊妙计: {
    duration: 1,
    announce: false,
    effect: "可将一张手牌当作本轮妙计打出",
    description: "本轮每人可在自己的出牌阶段将一张手牌当作本轮公布的锦囊打出一次",
  },
  坚壁清野: {
    duration: 2,
    announce: true,
    multiplier: RECOVERY_MULTIPLIER,
    effect: `修缮恢复 ${CITY_MEND_DEFENSE * RECOVERY_MULTIPLIER} 点，增援恢复 ${REINFORCE_DEFENSE * RECOVERY_MULTIPLIER} 点防御值`,
    description: `修缮和增援的恢复量变为平时的 ${RECOVERY_MULTIPLIER} 倍，最多补到满防。己方或对手的受损城池都能选，零防御都城除外。护盾和累计伤害不变`,
  },
  急行千里: {
    duration: 2,
    announce: true,
    bonus: MARCH_BONUS,
    effect: `每次行军多走 ${MARCH_BONUS} 步`,
    description: `每次行军自动多走 ${MARCH_BONUS} 步，与疾行和本回合的急行令叠加。额外回合也有效，拦停和回都必停照常`,
  },
  文和乱武: {
    duration: 2,
    announce: true,
    drawCount: PURSUIT_DRAW_COUNT,
    effect: `首攻或追击成功，立即摸最多 ${PURSUIT_DRAW_COUNT} 张锦囊`,
    description: `用锦囊或技能直接扣掉敌城护盾或防御值，出手者成为追击目标。原先无人被追击或伤及原目标的城池，立即摸 ${PURSUIT_DRAW_COUNT} 张随机锦囊，余牌不足时摸完为止。一次出手只领一次，自动燃烧不算`,
  },
} as const;
const FIRST_TREND_ROUND = 8;
const MIN_GAP = 3;
const MAX_GAP = 5;

export type TrendName = keyof typeof WORLD_TRENDS;
const names = Object.keys(WORLD_TRENDS) as TrendName[];
const firstCandidates = names.filter((name) => WORLD_TRENDS[name].announce);

interface TrendSchedule {
  readonly name: TrendName;
  readonly startRound: number;
  readonly endRound: number;
  /** 休养生息期间，公开记录本轮已经主动进攻的座位。 */
  readonly restAttackers?: readonly number[];
  /** 文和乱武生效时公开追击目标，null 表示可首攻。 */
  readonly pursuitTarget?: number | null;
  /** 开疆拓土按座位保存生效时的城池，与本场首次获奖的城池。 */
  readonly expansion?: readonly {
    readonly openingCities: readonly string[];
    readonly rewardedCity: string | null;
  }[];
}

export type PublicTrend = TrendSchedule & {
  readonly phase: "announced" | "active";
  readonly stratagem?: Stratagem;
};
export interface WorldTrend extends TrendSchedule {
  readonly phase: "scheduled" | PublicTrend["phase"];
  readonly stratagem?: Stratagem;
  /** 本批尚未抽中的名称只进权威存档。 */
  readonly remaining: readonly TrendName[];
}

/** 摘要与事件共用公开字段，间隔期不下发排期。 */
export function publicTrend(trend: WorldTrend | null): PublicTrend | null {
  if (trend === null || trend.phase === "scheduled") return null;
  const { name, phase, startRound, endRound, stratagem, restAttackers, expansion, pursuitTarget } =
    trend;
  return {
    name,
    phase,
    startRound,
    endRound,
    ...(restAttackers === undefined ? {} : { restAttackers: [...restAttackers] }),
    ...(pursuitTarget === undefined ? {} : { pursuitTarget }),
    ...(expansion === undefined ? {} : { expansion: structuredClone(expansion) }),
    ...(stratagem === undefined ? {} : { stratagem: structuredClone(stratagem) }),
  };
}

function scheduleTrend(name: TrendName, startRound: number): TrendSchedule {
  return { name, startRound, endRound: startRound + WORLD_TRENDS[name].duration - 1 };
}

function phaseAtRound({ name, startRound }: TrendSchedule, round: number): WorldTrend["phase"] {
  if (round >= startRound) return "active";
  return round === startRound - 1 && WORLD_TRENDS[name].announce ? "announced" : "scheduled";
}

function openProgress(name: TrendName, phase: WorldTrend["phase"], players: GameEngine["players"]) {
  if (phase !== "active") return {};
  if (name === "休养生息") return { restAttackers: [] };
  if (name === "文和乱武") return { pursuitTarget: null };
  if (name === "开疆拓土")
    return {
      expansion: players.map(({ properties }) => ({
        openingCities: properties.map(({ propertyId }) => propertyId),
        rewardedCity: null,
      })),
    };
  return {};
}

function drawName(dice: Dice, candidates: readonly TrendName[]): TrendName {
  return candidates[Math.floor(dice.nextFloat() * candidates.length)];
}

/** 只按抽取时的都城归属判断。破产后原都城可重新取得，已排定的场次不变。 */
function eligibleTrends(g: GameEngine, pool: readonly TrendName[]): TrendName[] {
  return pool.filter(
    (name) =>
      name !== "开疆拓土" || g.board.tiles.some(({ index }) => g.capitalOwnerOf(index) === null),
  );
}

/** 首场的名称由抽取结果决定，同一排期支持从预告前或进行中布置局面。 */
export function firstTrend(
  name: TrendName,
  round: number,
  players: GameEngine["players"],
): WorldTrend {
  if (!firstCandidates.includes(name)) throw new Error(`${name} 不能作为首场活动`);
  const schedule = scheduleTrend(name, FIRST_TREND_ROUND);
  if (round > schedule.endRound) throw new Error(`第 ${round} 轮首场活动已经结束`);
  const phase = phaseAtRound(schedule, round);
  return {
    ...schedule,
    phase,
    ...openProgress(name, phase, players),
    remaining: names.filter((candidate) => candidate !== name),
  };
}

/** 先留出完整空轮，再抽下一场。洗回时仅从本次候选里排除上场，余池仍保留它。 */
function nextTrend(g: GameEngine, previous: WorldTrend): WorldTrend {
  const { dice } = g;
  const gap = MIN_GAP + Math.floor(dice.nextFloat() * (MAX_GAP - MIN_GAP + 1));
  let pool = previous.remaining;
  let candidates = eligibleTrends(g, pool);
  if (candidates.length === 0) {
    pool = names;
    candidates = eligibleTrends(g, pool).filter((candidate) => candidate !== previous.name);
  }
  const name = drawName(dice, candidates);
  return {
    ...scheduleTrend(name, previous.endRound + gap + 1),
    phase: "scheduled",
    remaining: pool.filter((candidate) => candidate !== name),
  };
}

export function validateTrendSnapshot(snapshot: GameSnapshot, catalog: MapCatalog): void {
  const { trend, round, phase, turnPhase, pendingReaction } = snapshot;
  if (trend === null) {
    // 首次预告后，间隔期也有未公开的下一场排期。提前判胜会先取消竞赛再开决胜拼点窗。
    if (phase !== "Playing" || round < FIRST_TREND_ROUND - 1) return;
    if (
      turnPhase === "AwaitingReaction" &&
      pendingReaction?.payload.kind === "pindian" &&
      pendingReaction.payload.pindian.kind === "victory"
    )
      return;
    throw new Error("快照 trend 缺少天下大势排期");
  }
  if (
    trend === undefined ||
    typeof trend.name !== "string" ||
    !Object.hasOwn(WORLD_TRENDS, trend.name) ||
    !Number.isSafeInteger(round) ||
    round < 1 ||
    !Number.isSafeInteger(trend.startRound) ||
    !Number.isSafeInteger(trend.endRound) ||
    trend.startRound < FIRST_TREND_ROUND ||
    !Array.isArray(trend.remaining) ||
    (trend.startRound === FIRST_TREND_ROUND &&
      (!firstCandidates.includes(trend.name) || trend.remaining.length !== names.length - 1)) ||
    trend.remaining.some((name) => !names.includes(name) || name === trend.name) ||
    new Set(trend.remaining).size !== trend.remaining.length ||
    trend.endRound !== scheduleTrend(trend.name, trend.startRound).endRound ||
    round > trend.endRound ||
    trend.phase !== phaseAtRound(trend, round)
  )
    throw new Error("快照 trend 缺失或与活动轮次不符");
  validateStratagem(trend, snapshot.players.length);
  const target = pursuitTargetOf(trend);
  if (
    target !== undefined &&
    target !== null &&
    (!Number.isSafeInteger(target) ||
      target < 0 ||
      target >= snapshot.players.length ||
      snapshot.players[target].isBankrupt)
  )
    throw new Error("快照文和乱武追击目标须为在场座位");
  const expansion = expansionOf(trend);
  if (expansion !== null) {
    if (expansion.length !== snapshot.players.length) throw new Error("快照开疆拓土座位数不符");
    const cities = new Set<string>();
    for (const { openingCities, rewardedCity } of expansion) {
      if (
        !Array.isArray(openingCities) ||
        (rewardedCity !== null &&
          (catalog.get(rewardedCity) === null || openingCities.includes(rewardedCity)))
      )
        throw new Error("快照开疆拓土缺少有效的城池归属或获奖记录");
      for (const id of openingCities) {
        if (catalog.get(id) === null || cities.has(id))
          throw new Error("快照开疆拓土生效时的城池归属重复或无效");
        cities.add(id);
      }
    }
  }
  const attackers = restAttackersOf(trend);
  if (
    attackers !== null &&
    (new Set(attackers).size !== attackers.length ||
      attackers.some(
        (seat) => !Number.isSafeInteger(seat) || seat < 0 || seat >= snapshot.players.length,
      ))
  )
    throw new Error("快照休养生息进攻座位重复或越界");
}

export function publishTrend(g: GameEngine, trend: WorldTrend, pursuitFrom?: number | null): void {
  g.trend = trend;
  emitGameEvent(g, null, {
    kind: "trendChanged",
    trend: publicTrend(trend),
    ...(pursuitFrom !== undefined && { pursuitFrom }),
  });
}

/** 轮次已推进，技能候选尚未抽取，满额略过选技的座位也同步收到预告。 */
export function openRoundTrend(g: GameEngine): void {
  const { trend, round } = g;
  if (trend === null) {
    if (round === FIRST_TREND_ROUND - 1) {
      const name = drawName(g.dice, eligibleTrends(g, firstCandidates));
      publishTrend(g, firstTrend(name, round, g.players));
    }
    return;
  }
  const phase = phaseAtRound(trend, round);
  if (phase === "scheduled" || phase === trend.phase) return;
  const revealed = trend.name === "锦囊妙计" ? { stratagem: drawStratagem(g.dice) } : {};
  publishTrend(g, { ...trend, phase, ...revealed, ...openProgress(trend.name, phase, g.players) });
}

/** 资格由本场实际进攻决定，不按回合内的出牌次数推算。 */
export function restAttackersOf(trend: WorldTrend | PublicTrend): readonly number[] | null {
  const { restAttackers } = trend;
  if (trend.name !== "休养生息" || trend.phase !== "active") {
    if (restAttackers !== undefined) throw new Error("休养生息未生效却有进攻记录");
    return null;
  }
  if (!Array.isArray(restAttackers)) throw new Error("休养生息缺少进攻记录");
  return restAttackers;
}

/** 未生效时不记录进度；生效后无人被追击也是公开状态。 */
export function pursuitTargetOf(trend: WorldTrend | PublicTrend): number | null | undefined {
  const { pursuitTarget } = trend;
  if (trend.name !== "文和乱武" || trend.phase !== "active") {
    if (pursuitTarget !== undefined) throw new Error("文和乱武未生效却有追击目标");
    return undefined;
  }
  if (pursuitTarget === undefined) throw new Error("文和乱武缺少追击目标状态");
  return pursuitTarget;
}

export function expansionOf(
  trend: WorldTrend | PublicTrend,
): NonNullable<TrendSchedule["expansion"]> | null {
  const { expansion } = trend;
  if (trend.name !== "开疆拓土" || trend.phase !== "active") {
    if (expansion !== undefined) throw new Error("开疆拓土未生效却有城池归属记录");
    return null;
  }
  if (!Array.isArray(expansion)) throw new Error("开疆拓土缺少生效时的城池归属");
  return expansion;
}

/** 出牌扣账即失去资格，识破和额外回合都不撤回已公布的进攻。 */
export function recordRestAttack(g: GameEngine, seat: number): void {
  const { trend } = g;
  if (trend === null) return;
  const attackers = restAttackersOf(trend);
  if (attackers !== null && !attackers.includes(seat))
    publishTrend(g, { ...trend, restAttackers: [...attackers, seat] });
}

/** 一轮中所有实际回合、燃烧和守城收益都结清后，才结束本轮到期的活动。 */
export function closeRoundTrend(g: GameEngine): void {
  if (g.trend !== null && g.trend.phase === "active" && g.round === g.trend.endRound)
    publishTrend(g, nextTrend(g, g.trend));
}

/** 仅实际回合的摸牌阶段使用，起手发牌和其他得牌照常。 */
export function trendDrawBonus(trend: WorldTrend | null): number {
  return trend !== null && trend.phase === "active" && trend.name === "五谷丰登"
    ? WORLD_TRENDS.五谷丰登.drawBonus
    : 0;
}

/** 按每一笔实际结算时的风向加成，施火时间和城池归属不影响东风。 */
export function trendDamageBonus(
  trend: Pick<WorldTrend, "phase" | "name"> | null,
  origin: CityDamageOrigin,
): number {
  if (trend === null || trend.phase !== "active" || trend.name !== "东风已至") return 0;
  return origin === "fireBlast" || origin === "fireWall" || origin === "burning"
    ? WORLD_TRENDS.东风已至.fireBonus
    : 0;
}
