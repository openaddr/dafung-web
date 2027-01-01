import { SpearTip } from "@app/fx/SpearTip";
import type { TileVisualState } from "./city-scene";

export function WindGlyph({ size }: { size?: number }) {
  return (
    <svg
      width={size ?? "1.25em"}
      height={size ?? "0.65em"}
      viewBox="0 0 25 20"
      preserveAspectRatio="none"
      fill="none"
    >
      <path
        d="M22 7H12C4 7 11 -2 14 4M23 11H5C-1 11 3 4 6 7M19 15H9C5 15 7 21 11 18"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2.3"
      />
    </svg>
  );
}

/** 草选与窄匾在同一行画出实扣里的加成。未突破基础伤害时不占位。 */
export function damageBonusMarks({
  sharpen,
  trendBonus,
}: Pick<TileVisualState, "sharpen" | "trendBonus">) {
  let width = 0;
  const marks = [sharpen?.applied, trendBonus].map((amount, index) => {
    if (!amount) return null;
    const x = width;
    const digits = 7 + 10 * String(amount).length;
    width += 17 + digits;
    return (
      <g key={index} transform={`translate(${x} 0)`} color="var(--color-gold-bright)">
        {index === 0 ? <SpearTip size={17} /> : <WindGlyph size={17} />}
        <text
          x={17 + digits / 2}
          y={9}
          dominantBaseline="central"
          fill="currentColor"
          textLength={digits}
          lengthAdjust="spacingAndGlyphs"
        >
          +{amount}
        </text>
      </g>
    );
  });
  return { marks, width };
}
