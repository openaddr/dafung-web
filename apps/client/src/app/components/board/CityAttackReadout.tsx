import { rgba, Theme } from "@dafung/core/engine/theme";
import { FxViewport } from "@app/fx/FxViewport";
import { capitalFlagBox } from "./CapitalFlag";
import { damageBonusMarks } from "./CityDamageBonus";
import type { BoardLayout } from "./board-viewport";
import { TILE_SCALE } from "./city-scene";
import type { CityAttackPreview } from "./city-attack-preview";
import { CITY_PLAQUE, plaqueBottom, SHIELD_PATH, WALL_PATH } from "./city-plaque-geometry";

const colors = Theme.cityArt.nameplate;
const COIN_PATH = "M8 1a8 8 0 1 1 0 16a8 8 0 1 1 0-16M5 6h6v6H5Z";

/** 草选占城格上沿，保持城匾下方的盾、防、银两和触区不动。有旗时收在旗杆左边。 */
export function CityAttackForecast({
  layout,
  index,
  capital,
  hit,
}: {
  layout: BoardLayout;
  index: number;
  capital: boolean;
  hit: CityAttackPreview;
}) {
  const { projection, centers, fit } = layout;
  if (projection === null) return null;
  const center = centers[index];
  const target = projection.targets[index];
  const scale = projection.plaque.scale * TILE_SCALE;
  const right = capital ? capitalFlagBox(center).x : target.x + target.width;
  const width = Math.min(projection.plaque.width, (right - target.x) / scale);
  const height = CITY_PLAQUE.readoutSize + 2;
  const box = {
    x: Math.min(center.x - (width * scale) / 2, right - width * scale),
    y: Math.max(fit.y, target.y),
    width: width * scale,
    height: height * scale,
  };
  const { label } = hit.forecast;
  const bonus = damageBonusMarks(hit);
  const prefix = bonus.width > 0 ? "" : "预计";
  const textWidth = [...(prefix + label)].length * 18;
  const span = textWidth + bonus.width;
  return (
    <FxViewport box={box}>
      <g transform={`translate(${box.x} ${box.y}) scale(${scale})`}>
        <rect
          x={1}
          y={1}
          width={width - 2}
          height={height - 2}
          rx={3}
          fill={rgba(Theme.bgDeep)}
          stroke={rgba(Theme.goldBright)}
          strokeWidth={1.5}
          strokeDasharray="5 3"
        />
        <g
          transform={`translate(${width / 2} ${height / 2}) scale(${Math.min(1, (width - 6) / span)} 1) translate(${-span / 2} 0)`}
          fontFamily="var(--font-wenkai)"
          fontSize={18}
          textAnchor="middle"
        >
          <g transform="translate(0 -9)">{bonus.marks}</g>
          <text
            x={bonus.width + textWidth / 2}
            dominantBaseline="central"
            textLength={textWidth}
            lengthAdjust="spacingAndGlyphs"
            fill={rgba(Theme.goldBright)}
          >
            <tspan fill={rgba(Theme.paperDim)}>{prefix}</tspan>
            {label}
          </text>
        </g>
      </g>
    </FxViewport>
  );
}

/** 沿用受击图记，减号只占半个数字位。没有盾时把空间留给实扣防御与即时奖励。 */
function lossMarks({ shieldLoss, defenseLoss, immediateReward }: CityAttackPreview) {
  let edge = 0;
  const marks = [
    ...(shieldLoss > 0 ? [{ path: SHIELD_PATH, fill: colors.shield, amount: -shieldLoss }] : []),
    { path: WALL_PATH, fill: colors.defenseLight, amount: -defenseLoss },
    { path: COIN_PATH, fill: Theme.goldBright, amount: immediateReward },
  ].map(({ path, fill, amount }) => {
    const left = edge;
    const digits = String(Math.abs(amount)).length * 11;
    const start = 14 + (amount < 0 ? 6 : 0);
    edge += start + digits + 3;
    return (
      <g key={path} transform={`translate(${left} 0)`} fill={rgba(fill)}>
        <path d={path} transform="translate(0 -7.2) scale(.8)" fillRule="evenodd" />
        {amount < 0 && <rect x={14} y={-1} width={5} height={2} />}
        <text
          x={start}
          textAnchor="start"
          dominantBaseline="central"
          textLength={digits}
          lengthAdjust="spacingAndGlyphs"
        >
          {Math.abs(amount)}
        </text>
      </g>
    );
  });
  return { marks, span: edge - 3 };
}

/** 薄条原位列出本击前后的防御＋护盾。虚边内只列预计损失与即时奖励，不动城名、等级和触区。 */
export function CityAttackReadout({
  width,
  gradeWidth,
  defense,
  shield,
  hit,
}: {
  width: number;
  gradeWidth: number;
  defense: number;
  shield: number;
  hit: CityAttackPreview;
}) {
  const top = CITY_PLAQUE.y + CITY_PLAQUE.height;
  const bottom = plaqueBottom(1);
  const middle = top + 16;
  const shieldBefore = shield === 0 ? "" : `＋${shield}`;
  const shieldAfter = shield === hit.shieldLoss ? "" : `＋${shield - hit.shieldLoss}`;
  const space = width - gradeWidth;
  const digits =
    String(defense).length +
    shieldBefore.length +
    String(hit.remainingDefense).length +
    shieldAfter.length;
  const { marks, span } = lossMarks(hit);
  const scale = Math.min(1, (width - 6) / span);
  return (
    <g fontFamily="var(--font-wenkai)" fontSize={17} style={{ fontVariantNumeric: "tabular-nums" }}>
      <rect
        x={gradeWidth - width / 2}
        y={top}
        width={space}
        height={middle - top}
        fill={rgba(colors.empty)}
      />
      <text
        x={gradeWidth / 2}
        y={(top + middle) / 2}
        dominantBaseline="central"
        textLength={Math.min(space - 3, digits * 11 + 16)}
        lengthAdjust="spacingAndGlyphs"
        fill={rgba(colors.defenseLight)}
      >
        {defense}
        <tspan fill={rgba(colors.shield)}>{shieldBefore}</tspan>
        <tspan fill={rgba(Theme.goldBright)}>→</tspan>
        {hit.remainingDefense}
        <tspan fill={rgba(colors.shield)}>{shieldAfter}</tspan>
      </text>
      <rect
        x={1 - width / 2}
        y={middle}
        width={width - 2}
        height={bottom - middle - 1}
        rx={3}
        stroke={rgba(Theme.goldBright)}
        strokeWidth={1.5}
        strokeDasharray="5 3"
        fill={rgba(Theme.bgDeep)}
      />
      <g
        transform={`translate(${(-span * scale) / 2} ${(middle + bottom - 1) / 2}) scale(${scale} 1)`}
      >
        {marks}
      </g>
    </g>
  );
}
