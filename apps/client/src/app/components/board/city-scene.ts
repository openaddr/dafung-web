import type { BoardPos, TileDef } from "@dafung/core/engine/board";
import { formatCityDamageLoss } from "@dafung/core/engine/city-damage";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import type { CityTier } from "@dafung/core/engine/economy";
import type { CityBurning, CityShield } from "@dafung/core/engine/model";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { Theme } from "@dafung/core/engine/theme";
import type { SeatCity } from "@dafung/core/protocol/seat-queries";
import type { RoundSettlement } from "@app/fx/city-settlement";
import { riskDescription, type BurningRisk } from "./burning-risk";
import type { CityAttackPreview } from "./city-attack-preview";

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
  defenseReadout: "preview" | "result" | null;
  income?: RoundSettlement["cash"][number];
  /** 随本次余量保留的实扣分项，尚未揭晓的项不读。 */
  shieldLoss?: number;
  defenseLoss?: number;
  trendBonus?: number;
  protectedBy?: string;
  /** 本击降至的等级。城匾换到这一级才描金，随整次受击的余量一起撤下。 */
  loweredLevel?: number;
  cityChangePreview?: string;
  attackPreview?: CityAttackPreview;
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
  if (state.cityChangePreview !== undefined) parts.push("预计变化 " + state.cityChangePreview);
  if (occupants) parts.push("同城" + occupants);
  if (firePreview !== null && isCityPicked) parts.push("火烧连营目标");
  if (firePreview === "range") parts.push("在火烧范围内，免伤");
  if (firePreview === "affected") parts.push("火焰影响范围");
  if (firePreview === "own") parts.push("波及出牌者的城池");
  if (reactionTarget === "city") parts.push("锦囊目标城，待结算");
  if (reactionTarget === "fire") parts.push("火烧连营待结算");
  if (reactionTarget === "march") parts.push("暂停行军，等待城主决定是否拦停");
  const { fireSourceGuohao, burningDue } = state;
  if (burningDue)
    parts.push(fireSourceGuohao === undefined ? "燃烧到期" : fireSourceGuohao + "施加的燃烧到期");
  if (shieldLoss !== undefined) parts.push(`扣盾 ${shieldLoss} 点`);
  if (defenseLoss !== undefined) parts.push(`扣防 ${defenseLoss} 点`);
  if (state.trendBonus !== undefined) parts.push(`含东风已至加伤 ${state.trendBonus} 点`);
  if (protectedBy !== undefined) parts.push(`${protectedBy}发动空城计，保留 1 点防御值`);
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
  const hit = state.attackPreview;
  if (hit) {
    parts.push(
      "若本击生效",
      formatCityDamageLoss(hit),
      `余防 ${hit.remainingDefense} 点`,
      `本席即时奖励 ${formatMoney(hit.immediateReward)}`,
    );
    parts.push(hit.forecast.detail);
  }
  if (state.level === state.loweredLevel)
    parts.push(state.defense === 0 ? "破防降级" : "降级后按新上限回满");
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
