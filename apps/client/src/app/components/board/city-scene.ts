import type { BoardPos, TileDef } from "@dafung/core/engine/board";
import { formatCityDamageLoss, type CityDamageOrigin } from "@dafung/core/engine/city-damage";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import type { CityTier } from "@dafung/core/engine/economy";
import type { CityBurning, CityShield } from "@dafung/core/engine/model";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { Theme } from "@dafung/core/engine/theme";
import type { SeatCity } from "@dafung/core/protocol/seat-queries";
import type { RoundSettlement } from "@app/fx/city-settlement";
import type { StrikeReading } from "@app/fx/strike-readout";
import type { CityRecovery, CityStrike, StrikeLoss } from "@app/fx/city-strike";
import { CITY_REWARD_NAMES } from "@app/fx/settlement-receipt";
import { spearDescription, type SpearDamage } from "@app/fx/sharpen-spear";
import { riskDescription, type BurningRisk } from "./burning-risk";
import type { CityAttackPreview } from "./city-attack-preview";
import type { CityRisk } from "./city-risk";

export interface RamApproach {
  from: number;
  distance: number;
}

export interface TileVisualState {
  ownerColorIndex: number | null;
  ownerGuohao: string | null;
  formerOwnerGuohao?: string;
  formerOwnerColorIndex?: number;
  releasedBy?: { guohao: string; colorIndex: number };
  level: number | null;
  isCapital: boolean;
  isActive: boolean;
  /** 选都阶段已被选。 */
  isTaken: boolean;
  /** 当前可点的选都候选或出牌目标。 */
  isCityTarget: boolean;
  defenseReadout: "preview" | "result" | "risk" | null;
  risk?: CityRisk;
  income?: RoundSettlement["cash"][number];
  previousStrike?: StrikeReading;
  hitStrike?: CityStrike;
  hitOrigin?: CityDamageOrigin;
  takeover?: StrikeLoss["takeover"];
  strikeRewards?: StrikeLoss["rewards"];
  voidedStrike?: CityStrike;
  /** 随本次余量保留的实扣分项，尚未揭晓的项不读。 */
  shieldLoss?: number;
  defenseLoss?: number;
  sharpen?: SpearDamage;
  trendBonus?: number;
  protectedBy?: string;
  /** 本击降至的等级。城匾换到这一级才描金，随整次受击的余量一起撤下。 */
  loweredLevel?: number;
  cityChangePreview?: string;
  recovery?: CityRecovery;
  attackPreview?: CityAttackPreview;
  ramApproach?: RamApproach;
  capitalCandidateOrder: number | null;
  isCityPicked: boolean;
  isSeatLocation: boolean;
  isSeatHolding: boolean;
  occupants: string;
  occupantCount: number;
  firePreview: "range" | "affected" | "own" | null;
  reactionTarget: "city" | "fire" | "march" | null;
  /** 这些读数来自当前持有记录，无主城无防御值、护盾和燃烧。 */
  defense: number | null;
  shieldPoints: number;
  shieldExpiry: string | null;
  fireMarks: number;
  fireProgress: number;
  fireSourceSeat: number | null;
  fireSourceGuohao?: string;
  fireSourceColorIndex?: number;
  burningDue?: boolean;
  fireRisk?: BurningRisk;
}

/** 退盾时还不知道实际扣防。实扣为零的命中仍留一次 0，作废牌没有减数。 */
type Deductions = Pick<TileVisualState, "shieldLoss" | "defenseLoss">;
export function strikeDeductions({ shieldLoss, defenseLoss }: Deductions) {
  const parts: { shield: boolean; value: string }[] = [];
  if (shieldLoss !== undefined && shieldLoss > 0)
    parts.push({ shield: true, value: `−${shieldLoss}` });
  if (defenseLoss !== undefined && (defenseLoss > 0 || !parts.length))
    parts.push({ shield: false, value: defenseLoss === 0 ? "0" : `−${defenseLoss}` });
  return parts;
}

/** 前一击以浅色接在本击图标左侧。交接、保旗占用图标位时，把本击实扣也留在箭头后。 */
export function strikeComparison(state: TileVisualState, includeCurrent: boolean) {
  if (!state.previousStrike) return null;
  const amount = (hit: Deductions) =>
    strikeDeductions(hit)
      .map(({ shield, value }, index) => (shield ? "盾" : index ? "防" : "") + value)
      .join("");
  const { loss, strike } = state.previousStrike;
  const current = state.voidedStrike ?? state.hitStrike;
  const previous = loss?.sourceSeat === null ? undefined : strike;
  const changed = current?.seat !== previous?.seat;
  const before = changed && previous ? previous.guohao : "";
  const after = changed && current && !state.burningDue ? current.guohao : "";
  return {
    before: before + (loss ? amount(loss) : "免损"),
    saved: loss?.protected,
    after: "→" + after + (includeCurrent ? amount(state) : ""),
    showsActor: after !== "",
  };
}

export type CityHighlight = TileVisualState["firePreview"] | "focus";

export function cityHighlight(state: TileVisualState): CityHighlight {
  if (state.firePreview !== null) return state.firePreview;
  if (state.reactionTarget === "fire") return "affected";
  return state.isSeatHolding ? "focus" : null;
}

export interface CityScene {
  tile: TileDef;
  tier: CityTier;
  state: TileVisualState;
}

export type CitySceneSource = Pick<SeatCity, "tile" | "property" | "capital"> & {
  readonly owner: Pick<
    NonNullable<SeatCity["owner"]>,
    "guohao" | "colorIndex" | "level" | "defense" | "shield" | "burning"
  > | null;
};

/** 城匾读屏与快查共用。单批已显示总数，只在跨轮叠盾时逐项给出点数。 */
export function shieldExpiryText(shield: CityShield, owner: string, round?: number): string {
  const when = (expires: number) => (expires === round ? "本轮" : `第 ${expires} 轮`);
  if (shield.length === 1) return `${when(shield[0].expiresRound)}轮到${owner}时到期`;
  const batches = shield.map(({ points, expiresRound }) => `${when(expiresRound)} ${points} 点`);
  return `${batches.join("、")}，均在轮到${owner}时到期`;
}

/** 同一组火焰标记的进度与来源随城况一起揭晓。 */
export function cityFireState(fire: CityBurning | null) {
  return {
    fireMarks: fire === null ? 0 : fire.marks,
    fireProgress: fire === null ? 0 : fire.progress,
    fireSourceSeat: fire === null ? null : fire.sourceSeat,
  };
}

export function citySceneOf({ tile, property, owner, capital }: CitySceneSource): CityScene {
  return {
    tile,
    tier: property.tier,
    state: {
      ownerColorIndex: owner?.colorIndex ?? null,
      ownerGuohao: owner?.guohao ?? null,
      level: owner?.level ?? null,
      isCapital: owner !== null && capital !== null,
      isActive: false,
      isTaken: false,
      capitalCandidateOrder: null,
      isCityTarget: false,
      defenseReadout: null,
      isCityPicked: false,
      isSeatLocation: false,
      isSeatHolding: false,
      occupants: "",
      occupantCount: 0,
      firePreview: null,
      reactionTarget: null,
      defense: owner?.defense ?? null,
      shieldPoints: shieldPointsOf(owner?.shield),
      shieldExpiry:
        owner === null || owner.shield === undefined
          ? null
          : shieldExpiryText(owner.shield, owner.guohao),
      ...cityFireState(owner === null ? null : owner.burning),
    },
  };
}

export function cityBurnTurnsRemaining(progress: number): number {
  return CITY_BURN_TURNS - progress;
}

function voidedDescription(strike: CityStrike) {
  return `${strike.guohao}的${strike.cardId}被识破，本城免损`;
}

const damageNames = {
  normal: "受击",
  burning: "燃烧",
  fireWall: "火烧连营",
  fireBlast: "火攻",
};

function damageAction(origin: CityDamageOrigin, strike: CityStrike) {
  return origin === "jinnang" ? strike.cardId : damageNames[origin];
}

function previousStrikeDescription({ strike, loss }: StrikeReading) {
  if (loss === null) return voidedDescription(strike);
  const source = loss.sourceSeat === null ? "" : strike.guohao;
  const action = damageAction(loss.origin, strike);
  const spear = loss.sharpen ? `，${spearDescription(loss.sharpen)}` : "";
  const wind = loss.trendBonus !== undefined ? `，含东风已至加伤 ${loss.trendBonus} 点` : "";
  const saved = loss.protected ? `，${loss.ownerGuohao}发动空城计` : "";
  return `${source}${action}，${formatCityDamageLoss(loss)}${spear}${wind}${saved}`;
}

export function cityAccessibleDescription({ tier, state }: CityScene): string {
  const {
    isSeatLocation,
    capitalCandidateOrder,
    isSeatHolding,
    defenseReadout,
    shieldLoss,
    defenseLoss,
    protectedBy,
    occupants,
    isCityPicked,
    firePreview,
    reactionTarget,
  } = state;
  const parts = [Theme.cityTierNames[tier]];
  if (capitalCandidateOrder !== null) parts.push(`第${capitalCandidateOrder}座候选城`);
  if (isSeatLocation) parts.push("当前所选棋子所在城");
  if (isSeatHolding) parts.push("当前所选席位名下城池");
  if (defenseReadout === "preview") parts.push("攻城预览");
  if (state.ramApproach) parts.push(`兵荒马乱，冲车可攻第 ${state.ramApproach.distance} 格`);
  if (state.cityChangePreview !== undefined) parts.push("预计变化 " + state.cityChangePreview);
  if (state.recovery) {
    const { normal, bonus, full } = state.recovery;
    parts.push(`常规恢复 ${normal} 点`);
    if (bonus > 0) parts.push(`坚壁清野额外恢复 ${bonus} 点`);
    if (full) parts.push("已达满防");
  }
  if (occupants) parts.push("同城" + occupants);
  if (firePreview !== null && isCityPicked) parts.push("火烧连营目标");
  if (firePreview === "range") parts.push("在火烧范围内，免伤");
  if (firePreview === "affected") parts.push("火焰影响范围");
  if (firePreview === "own") parts.push("波及出牌者的城池");
  if (reactionTarget === "city") parts.push("锦囊目标城，待结算");
  if (reactionTarget === "fire") parts.push("火烧连营待结算");
  if (reactionTarget === "march") parts.push("暂停行军，等待城主决定是否拦停");
  const { hitStrike, hitOrigin, takeover } = state;
  if (state.previousStrike) parts.push("前一击" + previousStrikeDescription(state.previousStrike));
  const action = hitStrike && hitOrigin && !state.burningDue && damageAction(hitOrigin, hitStrike);
  if (action) parts.push((state.previousStrike ? "本击" : "") + hitStrike.guohao + action);
  else if (state.previousStrike) parts.push("本击");
  if (state.voidedStrike) parts.push(voidedDescription(state.voidedStrike));
  const { fireSourceGuohao, burningDue } = state;
  if (burningDue)
    parts.push(fireSourceGuohao === undefined ? "燃烧到期" : fireSourceGuohao + "施加的燃烧到期");
  if (shieldLoss !== undefined) parts.push(`扣盾 ${shieldLoss} 点`);
  if (defenseLoss !== undefined) parts.push(`扣防 ${defenseLoss} 点`);
  if (state.sharpen) parts.push(spearDescription(state.sharpen));
  if (state.trendBonus !== undefined) parts.push(`含东风已至加伤 ${state.trendBonus} 点`);
  if (protectedBy !== undefined) parts.push(`${protectedBy}发动空城计，保留 1 点防御值`);
  if (takeover) {
    const { ownerGuohao, ownerDamage, reason, rival } = takeover;
    if (hitStrike) parts.push(hitStrike.guohao + "最后一击");
    if (ownerGuohao === null) parts.push(reason);
    else parts.push(`${ownerGuohao}${reason}，累计 ${ownerDamage} 点`);
    if (rival)
      parts.push(`${rival.guohao}累计 ${rival.damage} 点${rival.bankrupt ? "，已破产" : ""}`);
  }
  if (state.strikeRewards) {
    for (const reward of state.strikeRewards) {
      const amounts = reward.parts.map(
        ({ kind, amount }) => CITY_REWARD_NAMES[kind] + " " + formatMoney(amount),
      );
      parts.push(reward.guohao + "获得" + amounts.join("、"));
    }
  }
  if (state.level === null)
    return [...parts, state.releasedBy ? `${state.releasedBy.guohao}破产，归无主` : "无主"].join(
      "，",
    );
  if (state.formerOwnerGuohao !== undefined)
    parts.push(`刚由${state.formerOwnerGuohao}转交${state.ownerGuohao}`);
  if (state.income)
    parts.push(
      `${state.ownerGuohao} · ${state.income.level} 级守城收益 ${formatCashChange(state.income.amount)}`,
    );
  parts.push(
    state.isCapital ? state.ownerGuohao + "都城" : state.ownerGuohao + "持有",
    state.level + " 级",
    "防御 " + state.defense + "／" + fullDefenseOf(state.level),
    "护盾 " + state.shieldPoints,
  );
  if (state.shieldPoints > 0 && state.shieldExpiry !== null) parts.push(state.shieldExpiry);
  if (state.risk?.kind === "debt") {
    const { buyer, amount, gap } = state.risk;
    parts.push(
      `${buyer.guohao}待付${state.ownerGuohao} ${formatMoney(amount)}，还差 ${formatMoney(gap)}`,
    );
  } else if (state.risk) {
    if (state.risk.rank !== null) parts.push("城主" + state.risk.rank);
    parts.push(state.risk.kind === "fire" ? "留意旧火" : "防御偏低");
  }
  const hit = state.attackPreview;
  if (hit) {
    parts.push(
      "若本击生效",
      formatCityDamageLoss(hit),
      `余防 ${hit.remainingDefense} 点`,
      `本席即时奖励 ${formatMoney(hit.immediateReward)}`,
    );
    parts.push(hit.forecast.detail);
    if (hit.sharpen) parts.push(spearDescription(hit.sharpen));
    if (hit.trendBonus !== undefined) parts.push(`含东风已至加伤 ${hit.trendBonus} 点`);
  }
  if (state.level === state.loweredLevel) {
    if (state.defense === 0) parts.push("破防降级");
    else if (state.defense === fullDefenseOf(state.level)) parts.push("降级后按新上限回满");
    else parts.push("击穿降级");
  }
  if (state.fireMarks > 0) {
    if (!burningDue && fireSourceGuohao !== undefined) parts.push(fireSourceGuohao + "施加燃烧");
    parts.push(`燃烧剩余 ${state.fireMarks} 次`);
    parts.push("距下次燃烧结算 " + cityBurnTurnsRemaining(state.fireProgress) + " 个实际回合");
    if (state.fireRisk) parts.push("若风向和城况不变，" + riskDescription[state.fireRisk]);
  }
  return parts.join("，");
}

/** 城楼、触区、缩略图和城池贴图共享同一局部坐标。 */
export const TILE_SCALE = 2.6;
export const CITY_ART_BOX = { x: -70, y: -76, w: 140, h: 144 };

export function cityTransform(position: BoardPos): string {
  return `translate(${position.x} ${position.y}) scale(${TILE_SCALE})`;
}

export function cityOpacity(city: CityScene, focused: boolean): number {
  const { state } = city;
  if (
    state.isTaken ||
    (focused &&
      !state.isCityTarget &&
      state.capitalCandidateOrder === null &&
      state.firePreview === null)
  )
    return 0.72;
  return 1;
}
