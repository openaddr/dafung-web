import { playerSealPaint, rgba, Theme } from "@dafung/core/engine/theme";
import { PlaqueSeal, plaqueSealWidth } from "@app/components/board/CityNamePlaque";
import type { StrikeLoss } from "./city-strike";

type Takeover = NonNullable<StrikeLoss["takeover"]>;

const SCORE = 24;
const GAP = 5;

/** 国号下沿与数字的短尺同拍出现，长度只比较本次交接的两席。 */
function Contribution({
  guohao,
  colorIndex,
  damage,
  leading,
  maximum,
  bankrupt,
  meterOnly,
}: {
  guohao: string;
  colorIndex: number | null;
  damage: number | null;
  leading: boolean;
  maximum: number;
  bankrupt?: boolean;
  meterOnly?: boolean;
}) {
  const width = plaqueSealWidth(guohao);
  const color = rgba(leading ? Theme.goldBright : Theme.paper);
  return (
    <>
      <g
        transform={`translate(${width / 2} ${meterOnly ? 9 : 11.5}) scale(1 ${meterOnly ? 0.85 : 1})`}
        stroke={leading ? color : "none"}
        strokeWidth={2}
      >
        <g className={bankrupt ? "city-bankrupt-seal" : undefined}>
          <PlaqueSeal
            guohao={guohao}
            width={width}
            seat={colorIndex === null ? null : playerSealPaint(colorIndex)}
          />
        </g>
        {bankrupt && (
          <line
            x1={-width / 2}
            y1={9}
            x2={width / 2}
            y2={-9}
            stroke={rgba(Theme.danger)}
            strokeWidth={3}
          />
        )}
      </g>
      {damage !== null && (
        <g transform={`translate(${meterOnly ? width / 2 - 11 : width + 2} 0)`} fill={color}>
          {!meterOnly && (
            <text
              x={11}
              y={9}
              dominantBaseline="central"
              fontFamily="var(--font-wenkai)"
              style={{ fontVariantNumeric: "tabular-nums" }}
              fontSize={18}
              textLength={Math.min(22, String(damage).length * 11)}
              lengthAdjust="spacingAndGlyphs"
            >
              {damage}
            </text>
          )}
          <rect y={19} width={22} height={3} opacity={0.25} />
          <rect y={19} width={(22 * damage) / maximum} height={3} />
        </g>
      )}
    </>
  );
}

/** 城边和窄匾共用同一对国号与累计值。退印时只留空位，交接后再替换实扣读数。 */
export function CitySuccession({
  takeover,
  revealed,
  compactWidth,
}: {
  takeover: Takeover;
  revealed: boolean;
  compactWidth?: number;
}) {
  const { ownerGuohao, ownerColorIndex, ownerDamage, rival } = takeover;
  const first = takeover.succession === "firstToReach";
  const compact = compactWidth !== undefined;
  const width =
    ownerGuohao === null ? plaqueSealWidth("无主") : plaqueSealWidth(ownerGuohao) + SCORE;
  const priority = first ? (compact ? 18 : 36) : 0;
  const departed = rival?.bankrupt && !compact;
  const full =
    width +
    priority +
    (rival === null ? 0 : GAP + plaqueSealWidth(rival.guohao) + SCORE) +
    (departed ? 36 : 0);
  // 极窄时把对照席的短尺移到印下，保留接城人的确数和先后依据。
  const meterOnly = compact && rival !== null && compactWidth < full * 0.8;
  const span = meterOnly ? full - SCORE : full;
  const maximum = Math.max(
    ownerDamage === null ? 0 : ownerDamage,
    rival === null ? 0 : rival.damage,
  );
  const size =
    compactWidth === undefined
      ? { width: `${span / 18}em`, height: "1.28em" }
      : { x: -compactWidth / 2, width: compactWidth, height: 23 };
  return (
    <svg
      {...size}
      viewBox={`0 0 ${span} 23`}
      preserveAspectRatio={
        compactWidth !== undefined && compactWidth < span ? "none" : "xMidYMid meet"
      }
      textAnchor="middle"
    >
      {revealed && (
        <>
          <Contribution
            guohao={ownerGuohao === null ? "无主" : ownerGuohao}
            colorIndex={ownerColorIndex}
            damage={ownerDamage}
            leading
            maximum={maximum}
          />
          {first && (
            <text
              x={width + priority / 2}
              y={11.5}
              dominantBaseline="central"
              fill={rgba(Theme.goldBright)}
              fontSize={17}
              fontFamily="var(--font-wenkai)"
            >
              {compact ? "先" : "先达"}
            </text>
          )}
          {rival && (
            <g transform={`translate(${width + priority + GAP} 0)`}>
              <Contribution {...rival} leading={false} maximum={maximum} meterOnly={meterOnly} />
            </g>
          )}
          {departed && (
            <text
              x={span - 18}
              y={11.5}
              dominantBaseline="central"
              fill={rgba(Theme.danger)}
              fontSize={17}
              fontFamily="var(--font-wenkai)"
            >
              破产
            </text>
          )}
        </>
      )}
    </svg>
  );
}
