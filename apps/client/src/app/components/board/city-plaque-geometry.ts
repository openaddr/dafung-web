export const CITY_PLAQUE = {
  y: 18,
  height: 23,
  nameY: 29.9,
  readoutY: 48.5,
  burningPulseY: 22,
};

export const CITY_READOUT_FONT = {
  fontFamily: "system-ui, sans-serif",
  fontWeight: 600,
} as const;

export function cityPlaqueSize(name: string) {
  const characters = [...name].length;
  const padding = 12;
  const neededWidth = characters * 21 + padding;
  const width = Math.min(94, Math.max(64, neededWidth));
  const fontSize = neededWidth > width ? (width - padding) / characters : 22;
  return { width, fontSize };
}

export function cityBurningBadgePosition(name: string) {
  const { width } = cityPlaqueSize(name);
  return { x: -width / 2 - 9, y: CITY_PLAQUE.y + CITY_PLAQUE.height };
}
