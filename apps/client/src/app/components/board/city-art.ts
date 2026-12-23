import { CITY_TIERS, type CityTier } from "@dafung/core/engine/economy";

export const CITY_ART_URLS = {
  terrain: "/assets/textures/match-board-v27.webp",
  table: "/assets/textures/match-table-v27.webp",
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

export function cityBuildingBox(ownerColorIndex: number | null) {
  const width = ownerColorIndex === null ? 96 : 116;
  const height = (width * CITY_ART_CELL.height) / CITY_ART_CELL.width;
  return { x: -width / 2, y: 10 - height, width, height };
}
