import type { CityTier } from "@dafung/core/engine/economy";

export const CITY_ART_URLS = {
  terrain: "/assets/textures/match-board-v27.webp",
  table: "/assets/textures/match-table-v27.webp",
  buildings: "/assets/textures/match-cities-v27.webp",
  roof: "/assets/textures/match-cities-roof-v27.webp",
} as const;

export const CITY_ART_CELL = { width: 240, height: 176 };
export const CITY_ART_ATLAS = { width: CITY_ART_CELL.width * 2, height: CITY_ART_CELL.height * 2 };

const CITY_ART_ORIGINS: Record<CityTier, readonly [number, number]> = {
  县: [0, 0],
  郡: [CITY_ART_CELL.width, 0],
  奇: [0, CITY_ART_CELL.height],
  名: [CITY_ART_CELL.width, CITY_ART_CELL.height],
};

export function cityArtCell(tier: CityTier) {
  const [x, y] = CITY_ART_ORIGINS[tier];
  return { x, y, ...CITY_ART_CELL };
}

export function cityBuildingBox(level: number | null) {
  const width = 116 * (level === null ? 0.82 : 1);
  const height = (width * CITY_ART_CELL.height) / CITY_ART_CELL.width;
  return { x: -width / 2, y: 12 - height, width, height };
}
