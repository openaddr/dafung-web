import { CITY_TIERS, type CityTier } from "@dafung/core/engine/economy";
import { CITY_PLAQUE } from "./city-plaque-geometry";

export const CITY_ART_URLS = {
  terrain: "/assets/textures/match-board-v27.webp",
  table: "/assets/textures/match-table-v27.webp",
  hand: "/assets/textures/hand-landscape.webp",
  buildings: "/assets/textures/match-cities-three.webp",
  roof: "/assets/textures/match-cities-roof-three.webp",
} as const;

export const CITY_ART_CELL = { width: 240, height: 176 };
export const CITY_ART_ATLAS = {
  width: CITY_ART_CELL.width * CITY_TIERS.length,
  height: CITY_ART_CELL.height,
};

export function cityArtCell(tier: CityTier) {
  return { x: CITY_TIERS.indexOf(tier) * CITY_ART_CELL.width, y: 0, ...CITY_ART_CELL };
}

export interface BuildingAppearance {
  tier: CityTier;
  ownerColorIndex: number | null;
}

// 图册每格的城墙底边，去掉各自的透明留白。城楼、落影和旗脚共享沙盘局部坐标。
const WALL_BOTTOM = { 县: 163, 郡: 163, 名: 171 } satisfies Record<CityTier, number>;
export const CITY_GROUND_Y = CITY_PLAQUE.y - 3.5;

export function cityBuildingBox({ tier, ownerColorIndex }: BuildingAppearance) {
  const width = (ownerColorIndex === null ? 96 : 116) * 1.08;
  const scale = width / CITY_ART_CELL.width;
  return {
    x: -width / 2,
    y: CITY_GROUND_Y - WALL_BOTTOM[tier] * scale,
    width,
    height: CITY_ART_CELL.height * scale,
  };
}
