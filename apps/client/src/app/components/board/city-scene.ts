import type { BoardPos, TileDef, TileEvent } from "@dafung/core/engine/board";
import { CITY_BURN_TURNS } from "@dafung/core/engine/constants";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import type { CityTier } from "@dafung/core/engine/economy";
import { Theme } from "@dafung/core/engine/theme";
import type { SeatCity } from "@dafung/core/protocol/seat-queries";

export interface TileVisualState {
  ownerColorIndex: number | null;
  ownerGuohao: string | null;
  level: number | null;
  capitalColorIndex: number | null;
  isActive: boolean;
  /** 选都阶段已被选。 */
  isTaken: boolean;
  /** 当前可点的选都候选或出牌目标。 */
  isSelectable: boolean;
  capitalCandidateOrder: number | null;
  isCityTarget: boolean;
  isCityPicked: boolean;
  isSeatLocation: boolean;
  isSeatHolding: boolean;
  firePreview: "range" | "affected" | "own" | null;
  reactionTarget: "city" | "fire" | "march" | null;
  /** 这些读数来自当前持有记录，无主城无防御值、护盾和燃烧。 */
  defense: number | null;
  shieldPoints: number;
  fireMarks: number;
  fireProgress: number;
}

export interface CityScene {
  tile: TileDef;
  tier: CityTier;
  state: TileVisualState;
}

export const CITY_EVENTS: Record<TileEvent, { mark: string; name: string }> = {
  treasure: { mark: "宝", name: "探宝" },
  market: { mark: "市", name: "商市" },
};

export type CitySceneSource = Pick<SeatCity, "tile" | "property" | "capital"> & {
  readonly owner: Pick<
    NonNullable<SeatCity["owner"]>,
    "guohao" | "colorIndex" | "level" | "defense" | "shield" | "burning"
  > | null;
};

export function citySceneOf({ tile, property, owner, capital }: CitySceneSource): CityScene {
  const shield = owner?.shield;
  return {
    tile,
    tier: property.tier,
    state: {
      ownerColorIndex: owner?.colorIndex ?? null,
      ownerGuohao: owner?.guohao ?? null,
      level: owner?.level ?? null,
      capitalColorIndex: capital?.colorIndex ?? null,
      isActive: false,
      isTaken: false,
      isSelectable: false,
      capitalCandidateOrder: null,
      isCityTarget: false,
      isCityPicked: false,
      isSeatLocation: false,
      isSeatHolding: false,
      firePreview: null,
      reactionTarget: null,
      defense: owner?.defense ?? null,
      shieldPoints: shield === undefined ? 0 : shield.points,
      fireMarks: owner?.burning?.marks ?? 0,
      fireProgress: owner?.burning?.progress ?? 0,
    },
  };
}

export function cityBurnTurnsRemaining(progress: number): number {
  return CITY_BURN_TURNS - progress;
}

export function cityAccessibleDescription(
  { tile, tier, state }: CityScene,
  { isSeatLocation, isCityPicked, firePreview, reactionTarget }: TileVisualState = state,
): string {
  const parts = [Theme.cityTierNames[tier]];
  if (tile.event !== undefined) parts.push(CITY_EVENTS[tile.event].name);
  if (isSeatLocation) parts.push("当前所选棋子所在城");
  if (firePreview !== null && isCityPicked) parts.push("火源");
  if (firePreview === "range") parts.push("在火烧范围内，免伤");
  if (firePreview === "affected") parts.push("将受火焰伤害");
  if (firePreview === "own") parts.push("己城将受火焰伤害");
  if (reactionTarget === "city") parts.push("锦囊目标城，待结算");
  if (reactionTarget === "fire") parts.push("火烧连营待结算");
  if (reactionTarget === "march") parts.push("行军暂驻，等待拦检");
  if (state.level === null) return [...parts, "无主"].join("，");
  const capital = state.capitalColorIndex !== null;
  parts.push(
    capital ? state.ownerGuohao + "都城" : state.ownerGuohao + "持有",
    state.level + " 级",
    "防御 " + state.defense + "／" + fullDefenseOf(state.level),
    "护盾 " + state.shieldPoints,
  );
  if (state.fireMarks > 0) {
    parts.push("距下次燃烧结算 " + cityBurnTurnsRemaining(state.fireProgress) + " 个实际回合");
  }
  return parts.join("，");
}

/** 城楼、触区、缩略图和城池贴图共享同一局部坐标。 */
export const TILE_SCALE = 2.6;
export const CITY_ART_BOX = { x: -70, y: -76, w: 140, h: 144 };
export const CITY_HIT_RADIUS = 62;
export const CITY_FRAME = { x: -60, y: -66, width: 120, height: 118, rx: 10 };

export function cityTransform(position: BoardPos): string {
  return `translate(${position.x} ${position.y}) scale(${TILE_SCALE})`;
}

export function cityOpacity(city: CityScene, focused: boolean): number {
  const { state } = city;
  if (
    focused &&
    !state.isSelectable &&
    state.capitalCandidateOrder === null &&
    state.firePreview === null
  )
    return 0.45;
  if (state.isTaken) return 0.4;
  return 1;
}
