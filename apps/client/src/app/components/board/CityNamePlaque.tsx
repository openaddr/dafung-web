import { useId, type CSSProperties } from "react";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { Theme, playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { CITY_PLAQUE, cityPlaqueSize, plaqueBottom } from "./city-plaque-geometry";
import type { CityHighlight, TileVisualState } from "./city-scene";

const colors = Theme.cityArt.nameplate;
const highlightEdges = {
  focus: Theme.cityArt.focusLight,
  affected: Theme.cityArt.fireHalo,
  own: Theme.cityArt.fireHalo,
  range: null,
};

/** 四角跟城匾同缩放。下角停在防御条两侧，让开条下确数。 */
function TargetCorners({ width, bottom }: { width: number; bottom: number }) {
  const x = width / 2 + 4;
  const start = CITY_PLAQUE.targetTop + 15;
  const corners = `M${-x} ${start}v-15h17M${x} ${start}v-15h-17M${-x} ${bottom - 13}v13h14M${x} ${bottom - 13}v13h-14`;
  return (
    <g fill="none">
      <path d={corners} stroke={rgba(Theme.goldBright)} strokeWidth={5.5} />
      <path d={corners} stroke={rgba(Theme.cityArt.fireEdge)} strokeWidth={3.5} />
    </g>
  );
}

/** 沙盘局部演出提供上一拍的实值，静态贴图和详情只画当前值。 */
export type PlaqueTransition = {
  shield: number;
  duration: number;
} & (
  | { kind: "shield" }
  | { kind: "defense" | "mend"; defense: number }
  | { kind: "upgrade"; defense: number; level: number }
);

export function CityNamePlaque({
  name,
  state,
  highlight,
  maxWidth = CITY_PLAQUE.width,
  transition,
  departingLevel,
}: {
  name: string;
  state: TileVisualState;
  highlight: CityHighlight;
  maxWidth?: number;
  transition?: PlaqueTransition;
  /** 仅降级拍在局部视口中保留退去的旧数字。 */
  departingLevel?: number;
}) {
  const { level, defense, shieldPoints, isCityPicked } = state;
  const seat = state.ownerColorIndex === null ? null : playerSealPaint(state.ownerColorIndex);
  const owned = seat !== null && level !== null && defense !== null;
  const lowered = state.defenseReadout === "result" && level === state.loweredLevel;
  const { width, gradeWidth, textLength } = cityPlaqueSize(name, maxWidth, owned);
  const { y, height, nameY, nameFontSize, barHeight } = CITY_PLAQUE;
  const frame = { x: -width / 2, y, width, height: owned ? height + barHeight : height, rx: 3.5 };
  const highlightEdge = highlight === null ? null : highlightEdges[highlight];
  const candidate = state.isCityTarget && !isCityPicked && state.firePreview === null;
  // 待答沿用目标角框，青边只标定位席名下的城池。火烧仍按实际受击范围描边。
  const waiting = state.reactionTarget === "march" || state.reactionTarget === "city";
  // 起点也可能受击。角框和深底标出起点，外沿仍要表达实际受击和误伤。
  const hit = highlight === "affected" || highlight === "own";
  const accent = isCityPicked && !hit ? Theme.goldBright : highlightEdge;
  // 定位只换名下城池的城名底色，候选、草选和受击保留各自的标记。
  const located = highlight === "focus" && !state.isCityTarget && !isCityPicked;
  const paper = state.isCityTarget ? Theme.seatCandidateSurface : colors.neutralFill;
  // 误伤纹向两侧多露一截，下沿不再下探到城防数字。
  const side = highlight === "own" ? 2 : 0;
  const stripes = useId();
  const levelClip = useId();
  const levelLabel = {
    x: frame.x + gradeWidth / 2 + 0.5,
    y: frame.y + frame.height / 2,
    dominantBaseline: "central" as const,
  };
  return (
    <g textAnchor="middle">
      {highlight === "own" && (
        <defs>
          <pattern
            id={stripes}
            width={12}
            height={12}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(35)"
          >
            <rect width={12} height={12} fill={rgba(Theme.cityArt.friendlyFireLight)} />
            <rect width={6} height={12} fill={rgba(Theme.cityArt.friendlyFireDark)} />
          </pattern>
        </defs>
      )}
      {(waiting || (isCityPicked && (state.isCityTarget || state.firePreview !== null))) && (
        <TargetCorners width={maxWidth} bottom={y + frame.height + 1} />
      )}
      {candidate && (
        <rect
          x={frame.x - 2.5}
          y={frame.y - 2.5}
          width={frame.width + 5}
          height={frame.height + 5}
          rx={5}
          fill="none"
          stroke={rgba(Theme.cityArt.nameplate.neutralFrame, 0.56)}
          strokeWidth={2}
          strokeDasharray="3 3"
        />
      )}
      {isCityPicked && !hit && (
        <rect {...frame} fill="none" stroke={rgba(Theme.cityArt.fireEdge)} strokeWidth={9} />
      )}
      {accent !== null && (
        <rect
          {...frame}
          x={frame.x - side}
          width={frame.width + side * 2}
          fill="none"
          stroke={highlight === "own" ? `url(#${stripes})` : rgba(accent)}
          strokeWidth={hit ? 9 : 5}
        />
      )}
      <rect
        {...frame}
        fill={rgba(owned ? colors.frame : colors.neutralFrame)}
        stroke={owned && accent === null ? rgba(seat.fill) : undefined}
        strokeWidth={1.5}
      />
      <rect
        x={frame.x + 1.5}
        y={y + 1.5}
        width={width - 3}
        height={height - 3}
        rx={2}
        fill={located ? "var(--bv-location-surface)" : rgba(isCityPicked ? Theme.lacquer : paper)}
      />
      {owned && (
        <>
          <rect
            x={frame.x + 1}
            y={y + 1}
            width={gradeWidth - 1}
            height={frame.height - 2}
            rx={1.5}
            fill={rgba(seat.fill)}
            stroke={lowered ? rgba(Theme.goldBright) : undefined}
            strokeWidth={3}
          />
          <g
            fontFamily="system-ui, sans-serif"
            fontSize={gradeWidth * 1.15}
            fontWeight={700}
            fill={rgba(seat.ink)}
            clipPath={departingLevel === undefined ? undefined : `url(#${levelClip})`}
          >
            {departingLevel !== undefined && (
              <>
                <clipPath id={levelClip}>
                  <rect x={frame.x} y={y + 2} width={gradeWidth} height={frame.height - 4} />
                </clipPath>
                <text className="fx-grade-out" {...levelLabel}>
                  {departingLevel}
                </text>
              </>
            )}
            <text
              className={departingLevel === undefined ? undefined : "fx-grade-in"}
              {...levelLabel}
            >
              {level}
            </text>
          </g>
          {lowered && (
            <path
              transform={`translate(${levelLabel.x} ${y + frame.height - 6})`}
              d="M-5 -2L0 1L5 -2"
              stroke={rgba(seat.ink)}
              strokeWidth={2.5}
              fill="none"
            />
          )}
          <CityDefensePaint
            left={frame.x + gradeWidth}
            width={width - gradeWidth}
            transition={transition}
            defense={defense}
            level={level}
            shieldPoints={shieldPoints}
          />
          {state.cityChangePreview !== undefined ? (
            <CityDefenseReadout width={width} value={state.cityChangePreview} />
          ) : state.defenseReadout ? (
            <CityDefenseReadout
              width={width}
              value={defense}
              shieldPoints={shieldPoints}
              shieldLoss={state.shieldLoss}
              protection={
                state.defenseReadout === "result" && state.protectedBy !== undefined
                  ? { guohao: state.protectedBy, seat }
                  : undefined
              }
              highlight={
                transition?.kind === "shield" && state.shieldLoss
                  ? "shield"
                  : transition?.kind === "defense" && state.defenseLoss
                    ? "defense"
                    : undefined
              }
            />
          ) : null}
        </>
      )}
      <text
        x={gradeWidth / 2}
        y={nameY}
        dominantBaseline="central"
        fontFamily="var(--font-deco)"
        fontSize={nameFontSize}
        textLength={textLength}
        lengthAdjust="spacingAndGlyphs"
        fontWeight={400}
        fill={rgba(isCityPicked ? Theme.goldBright : located ? Theme.paper : colors.ink)}
      >
        {name}
      </text>
    </g>
  );
}

function CityDefensePaint({
  left,
  width,
  defense,
  level,
  shieldPoints,
  transition,
}: {
  left: number;
  width: number;
  defense: number;
  level: number;
  shieldPoints: number;
  transition?: PlaqueTransition;
}) {
  const clipId = useId();
  const fill = {
    x: left + 1.5,
    y: CITY_PLAQUE.y + CITY_PLAQUE.height,
    width: width - 3,
    height: CITY_PLAQUE.barHeight - 1.5,
  };
  const measure = (value: number, shield: number, grade: number) => {
    const unit = fill.width / Math.max(fullDefenseOf(grade), value + shield);
    return { value, unit, defenseWidth: value * unit, shieldWidth: shield * unit };
  };
  const { defenseWidth, shieldWidth, unit } = measure(defense, shieldPoints, level);
  const before =
    transition &&
    measure(
      transition.kind === "shield" ? defense : transition.defense,
      transition.shield,
      transition.kind === "upgrade" ? transition.level : level,
    );
  // 溢出盾按旧量程只收白段。升级先换等级，再整条换到新上限，避免把量程缩短演成回防。
  const rescale =
    before &&
    (transition.kind === "upgrade" || (transition.kind === "shield" && before.unit < unit));
  const repaired =
    before && defense > before.value && transition?.kind === "mend"
      ? { x: fill.x + before.defenseWidth, width: defenseWidth - before.defenseWidth }
      : null;
  const slide = (x: number, width: number, endWidth = width) =>
    transition &&
    ({
      "--bar-width": `${width}px`,
      "--bar-x": `${x}px`,
      ...(rescale && { "--bar-end-width": `${endWidth}px` }),
      animationDuration: `${transition.duration}ms`,
    } as CSSProperties);
  const ticks = Math.floor(Math.max(before ? before.value : defense, defense) / 5);
  return (
    <g data-city-defense-bar data-rescale={rescale || undefined} pointerEvents="none">
      <defs>
        <clipPath id={clipId}>
          <rect {...fill} rx={2} />
        </clipPath>
        <clipPath id={clipId + "-defense"}>
          <rect
            {...fill}
            width={defenseWidth}
            style={before && slide(fill.x, before.defenseWidth)}
          />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect {...fill} fill={rgba(colors.empty)} />
        <g className="city-defense-fill" clipPath={`url(#${clipId}-defense)`}>
          <rect {...fill} fill={rgba(colors.defense)} />
          <rect {...fill} height={1.5} fill={rgba(colors.defenseLight)} />
          {Array.from({ length: ticks }, (_, i) => {
            const value = (i + 1) * 5;
            const x = (step: number) => fill.x + value * step - 1.5;
            return (
              <rect
                key={value}
                x={x(unit)}
                y={fill.y}
                width={1.5}
                height={fill.height * (value % 10 === 0 ? 0.74 : 0.4)}
                fill={rgba(colors.empty)}
                style={before && slide(x(before.unit), 1.5)}
              />
            );
          })}
        </g>
        {/* 白盾只在与绿段相接处留下暗边，盾耗尽时随宽度一同消失。 */}
        <rect
          {...fill}
          style={
            before &&
            slide(fill.x + before.defenseWidth, before.shieldWidth, shieldPoints * before.unit)
          }
          x={fill.x + defenseWidth}
          width={shieldWidth}
          stroke={rgba(colors.empty)}
          strokeWidth={2}
          paintOrder="stroke"
          fill={rgba(colors.shield)}
        />
        {/* 叠盾可能压缩量程。沿新量程越过旧盾，只描亮本次新增的一段。 */}
        {transition?.kind === "shield" && shieldPoints > transition.shield && (
          <rect
            className="fx-shield-bind"
            {...fill}
            x={fill.x + defenseWidth + transition.shield * unit}
            width={(shieldPoints - transition.shield) * unit}
            fill="var(--color-paper)"
            stroke="var(--color-gold-bright)"
            strokeWidth={2}
          />
        )}
        {repaired && (
          <g className="fx-city-repair">
            <rect
              {...fill}
              {...repaired}
              style={
                {
                  "--bar-width": "0px",
                  "--bar-x": `${repaired.x}px`,
                  animationDuration: "var(--city-improve)",
                } as CSSProperties
              }
              fill="var(--color-pawn-picked-ring)"
            />
          </g>
        )}
      </g>
      {repaired && (
        <g
          className="fx-city-sparks"
          transform={`translate(${repaired.x + repaired.width / 2} ${fill.y - 5})`}
        >
          <path d="M0 -4L1 -1L4 0L1 1L0 4L-1 1L-4 0L-1 -1Z" />
          <circle cx="-7" cy="2" r="1.9" />
          <circle cx="6" cy="-2" r="1.8" />
        </g>
      )}
    </g>
  );
}

function CityDefenseReadout({
  value,
  shieldPoints = 0,
  shieldLoss = 0,
  highlight,
  protection,
  width,
}: {
  value: number | string;
  shieldPoints?: number;
  shieldLoss?: number;
  highlight?: "shield" | "defense";
  protection?: { guohao: string; seat: ReturnType<typeof playerSealPaint> };
  width: number;
}) {
  // 以命中前的盾位定下防御数字的中心。盾位变短或整段撤下时，防御读数不重新居中。
  const digits = (n: number | string) => String(n).length * 15;
  const beforeShield = shieldPoints + shieldLoss;
  const reserve = beforeShield > 0 ? 18 + digits(beforeShield) : 0;
  const scale = Math.min(1, (width - 4) / (digits(value) + reserve));
  const edge = (digits(value) - reserve) / 2;
  const slot = (x: number, size: number) => ({
    x: x * scale,
    textLength: size * scale,
    lengthAdjust: "spacingAndGlyphs",
  });
  // 「19→20」等操作预览保留墨字纸边。当前值在薄条下共用墨底，收口不超过原有留位。
  const changePreview = typeof value === "string";
  const top = CITY_PLAQUE.y + CITY_PLAQUE.height + CITY_PLAQUE.barHeight - 0.7;
  const center = (-reserve / 2) * scale;
  // 最窄城格只收印与角框，保留数字的原字号和中心。
  const sealScale = Math.min(1, width / 70);
  return (
    <>
      {!changePreview && (
        <rect
          x={-width / 2}
          y={top}
          width={width}
          height={plaqueBottom(1) - top}
          rx={3.5}
          fill={rgba(colors.empty)}
        />
      )}
      {/* 保城只占已空出的盾位。国号印接住金色角框，不挪动余防和等级上方的火纹。 */}
      {protection && (
        <g
          data-city-protection=""
          transform={`translate(0 ${CITY_PLAQUE.readoutY - 1})`}
          stroke={rgba(Theme.goldBright)}
          strokeWidth={2}
          fill="none"
        >
          <path
            transform={`translate(${center} 0) scale(${sealScale} 1)`}
            d="M-5 -9H-10V-4M5 -9H10V-4M-5 9H-10V4M5 9H10V4"
          />
          <g transform={`translate(${width / 2 - 12 * sealScale} 0) scale(${sealScale})`}>
            <rect x={-10} y={-10} width={20} height={20} rx={2} fill={rgba(protection.seat.fill)} />
            <text
              dominantBaseline="central"
              fontFamily="var(--font-brush)"
              fontSize={19}
              textLength={18}
              lengthAdjust="spacingAndGlyphs"
              fill={rgba(protection.seat.ink)}
              stroke="none"
            >
              {protection.guohao}
            </text>
          </g>
        </g>
      )}
      <text
        y={CITY_PLAQUE.readoutY}
        dominantBaseline="central"
        fontFamily="monospace"
        fontSize={CITY_PLAQUE.readoutSize}
        fontWeight={700}
        fill={rgba(
          changePreview ? colors.ink : protection ? Theme.goldBright : colors.defenseLight,
        )}
        stroke={changePreview ? rgba(colors.readoutStroke) : undefined}
        strokeWidth={4}
        strokeLinejoin="round"
        paintOrder="stroke"
      >
        <tspan
          {...slot(-reserve / 2, digits(value))}
          data-city-hit={highlight === "defense" || undefined}
        >
          {value}
        </tspan>
        {shieldPoints > 0 && (
          <>
            <tspan {...slot(edge + 9, 18)} fontSize={18} fill={rgba(Theme.paperDim)}>
              ＋
            </tspan>
            <tspan
              {...slot(edge + 18 + digits(shieldPoints) / 2, digits(shieldPoints))}
              fill={rgba(colors.shield)}
              data-city-hit={highlight === "shield" || undefined}
            >
              {shieldPoints}
            </tspan>
          </>
        )}
      </text>
    </>
  );
}
