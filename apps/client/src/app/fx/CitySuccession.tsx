import { playerSealPaint, rgba, Theme } from "@dafung/core/engine/theme";
import { PlaqueSeal, plaqueSealWidth } from "@app/components/board/CityNamePlaque";
import type { StrikeLoss } from "./city-strike";

type Takeover = NonNullable<StrikeLoss["takeover"]>;

const SCORE = 24;
const GAP = 5;
const IMPACT = 12;

/** 朱砂裂痕落在末击席的印旁。新主看金框，刻度只比累计伤害。 */
function LastHit() {
  return <path d="M6 2h6l-5 7h4L1 22l4-10H1z" fill={rgba(Theme.danger)} />;
}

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
  const { finisher } = takeover;
  const ownerHit = finisher !== null && takeover.toSeat === finisher.seat;
  const rivalHit = finisher !== null && rival?.seat === finisher.seat;
  const separate = !ownerHit && !rivalHit && finisher;
  const width =
    (ownerGuohao === null ? plaqueSealWidth("无主") : plaqueSealWidth(ownerGuohao) + SCORE) +
    (ownerHit ? IMPACT : 0);
  const extra = separate ? GAP + IMPACT + plaqueSealWidth(separate.guohao) : 0;
  const priority = first ? (compact ? 18 : 36) : 0;
  const departed = rival?.bankrupt && !compact;
  const full =
    width +
    priority +
    (rival === null ? 0 : GAP + plaqueSealWidth(rival.guohao) + SCORE) +
    (rivalHit ? IMPACT : 0) +
    extra +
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
          {ownerHit && <LastHit />}
          <g transform={ownerHit ? `translate(${IMPACT} 0)` : undefined}>
            <Contribution
              guohao={ownerGuohao === null ? "无主" : ownerGuohao}
              colorIndex={ownerColorIndex}
              damage={ownerDamage}
              leading
              maximum={maximum}
            />
          </g>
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
              {rivalHit && <LastHit />}
              <g transform={rivalHit ? `translate(${IMPACT} 0)` : undefined}>
                <Contribution {...rival} leading={false} maximum={maximum} meterOnly={meterOnly} />
              </g>
            </g>
          )}
          {departed && (
            <text
              x={span - extra - 18}
              y={11.5}
              dominantBaseline="central"
              fill={rgba(Theme.danger)}
              fontSize={17}
              fontFamily="var(--font-wenkai)"
            >
              破产
            </text>
          )}
          {separate && (
            <g transform={`translate(${span - extra + GAP} 0)`}>
              <LastHit />
              <g transform={`translate(${IMPACT} 0)`}>
                <Contribution {...separate} damage={null} leading={false} maximum={maximum} />
              </g>
            </g>
          )}
        </>
      )}
    </svg>
  );
}
