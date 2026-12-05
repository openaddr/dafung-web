import type { CityTier } from "@dafung/core/engine/economy";

export const CITY_ART_URLS = {
  terrain: "/assets/textures/match-board-v27.webp",
  table: "/assets/textures/match-table-v27.webp",
  buildings: "/assets/textures/match-cities-v27.webp",
  roof: "/assets/textures/match-cities-roof-v27.webp",
} as const;

export const CITY_ART_CELL = { width: 240, height: 176 };
export const CITY_ART_ATLAS = { width: CITY_ART_CELL.width * 2, height: CITY_ART_CELL.height * 2 };

// 连同描边和阴影，城匾下沿要留在关中图下一排城楼的屋顶上方。
export const CITY_PLAQUE = { y: 3, ownedNameHeight: 26, barHeight: 21, radius: 4 };

export function cityPlaqueSize(name: string, owned: boolean) {
  const characters = [...name].length;
  const nameSize = 21;
  const padding = 12;
  // 两组读数各可排两位数。给条外的燃烧留出空间，长城名在同一个匾面内缩字。
  const neededWidth = characters * nameSize + padding;
  const width = Math.min(94, Math.max(owned ? 74 : 62, neededWidth));
  const fontSize = neededWidth > width ? (width - padding) / characters : nameSize;
  return { width, fontSize };
}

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
