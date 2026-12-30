import type { CSSProperties } from "react";
import type { SiegeContact } from "./attack-motion";
import type { SiegeApproach } from "./siege-approach";
import { FxViewport } from "./FxViewport";
import { StoneChip } from "./StoneShot";
import { getCatchupScale } from "./timings";

const INK = "var(--color-bg-deep)";
const BRASS = "var(--color-card-gold)";
const LIGHT = "var(--color-paper)";
const TIMBER = "var(--color-match-wood-rim)";
const WOOD = "var(--color-match-wood-surface)";
const RED = "var(--color-danger)";
const STEEL = "var(--color-defense-shield)";

/** 只围住这一击的接触点。待答留两段虚弧，放行后金锋内收，给城门和受力留空。 */
export function SiegeTarget({
  path: { point },
  tile,
  duration,
}: {
  path: SiegeApproach;
  tile: number;
  duration?: number;
}) {
  const waiting = duration === undefined;
  const move = !waiting && getCatchupScale() === 1;
  return (
    <FxViewport
      className="fx-siege-target"
      box={{ x: point.x - 182, y: point.y - 78, width: 364, height: 156 }}
    >
      <g clipPath="url(#fx-line-clip)" data-siege-target={tile}>
        {[-1, 1].map((side) => (
          <g key={side} transform={`translate(${point.x} ${point.y}) scale(${side} 1)`}>
            <g
              className={move ? "fx-siege-aim" : undefined}
              style={move ? { animationDuration: `${duration}ms` } : undefined}
              stroke={INK}
              strokeWidth={8}
              strokeLinejoin="round"
            >
              {waiting ? (
                <path
                  d="M112 -64Q180 0 112 64"
                  fill="none"
                  stroke="var(--color-gold-bright)"
                  strokeDasharray="24 16"
                  strokeLinecap="round"
                />
              ) : (
                <>
                  <path d="M103 -69Q195 0 103 69L132 16L105 0L132 -16Z" fill={BRASS} />
                  <path d="M145 -26L130 0L145 26L151 0Z" fill={LIGHT} stroke="none" />
                </>
              )}
            </g>
          </g>
        ))}
      </g>
    </FxViewport>
  );
}

/** 沿盾脊开裂，露出咬合的断面。整盾仍保留中央菱钉，减动时也沿用这两种盾形。 */
export function ImpactShield({ broken }: { broken: boolean }) {
  const seam = broken ? "L-9 18L8 -5L-7 -25Z" : "Z";
  return (
    <g stroke={INK} strokeWidth={8} strokeLinejoin="round">
      {[-1, 1].map((side) => (
        <g key={side} transform={`translate(${broken ? side * 12 : 0} 0)`}>
          <g className={broken ? (side < 0 ? "fx-shield-left" : "fx-shield-right") : undefined}>
            <path
              d={`M0 -79Q${side * 30} -59 ${side * 70} -58L${side * 65} -6Q${side * 60} 40 0 73${seam}`}
              fill={LIGHT}
            />
            <path
              d={`M${side * 12} -54L${side * 52} -44L${side * 49} -10Q${side * 44} 20 ${side * 14} 45Z`}
              fill={STEEL}
              strokeWidth={4}
            />
            <circle cx={side * 37} cy={-28} r={6} fill={LIGHT} stroke="none" />
          </g>
        </g>
      ))}
      {!broken && <path d="M0 -40L23 -3L0 36L-23 -3Z" fill={BRASS} />}
    </g>
  );
}

function GateStrike() {
  return (
    <g className="fx-city-gate" strokeLinejoin="round">
      <path
        d="M-51 51V-14Q-51 -75 0 -75Q48 -75 48 -14V51Z"
        stroke={INK}
        fill={WOOD}
        strokeWidth={10}
      />
      <path d="M-39 48V-14Q-39 -63 0 -63T36 -14V48" stroke={RED} strokeWidth={9} fill="none" />
      <path d="M-2 -63V49 M-34 -29H33 M-34 28H33" stroke={BRASS} strokeWidth={7} />
    </g>
  );
}

// 两枚侧飞、两枚上扬、一枚回弹。命中方向偏移落点，碎石抛起再落回城匾上方。
const CHIPS = [
  { side: -105, forward: 59, rise: 47, size: 1.05 },
  { side: 93, forward: 68, rise: 58, size: 1 },
  { side: -51, forward: 36, rise: 102, size: 0.76 },
  { side: 28, forward: 52, rise: 88, size: 0.84 },
  { side: 12, forward: -103, rise: 32, size: 0.64 },
];

function Fragments({ path }: { path: SiegeApproach }) {
  return CHIPS.map(({ side, forward, rise, size }) => {
    const x = side + path.incoming.x * forward;
    const y = -rise + path.incoming.y * forward * 0.4;
    const flight = {
      "--crest": `${x * 0.62}px ${y}px`,
      "--land": `${x}px ${y * 0.4 + 18}px`,
      "--spin": x < 0 ? "-146deg" : "146deg",
    } as CSSProperties;
    return (
      <g className="fx-siege-chip" style={flight} key={side}>
        <g transform={`scale(${size})`}>
          {path.weapon === "投石" ? (
            <StoneChip />
          ) : (
            <path
              d="M-30 10L13 -13L29 -7L11 1L16 4Z"
              fill={TIMBER}
              stroke={INK}
              strokeWidth={5}
              strokeLinejoin="round"
            />
          )}
        </g>
      </g>
    );
  });
}

/** 碰撞只闪一次。碎石在落点迸出，穿盾时门扇与木屑等到扣防拍。 */
export function SiegeImpact({
  path,
  contact,
  duration,
}: {
  path: SiegeApproach;
  contact: SiegeContact;
  duration: number;
}) {
  const { point, incoming, weapon } = path;
  const { shield, gate, gateDelay } = contact;
  const style = {
    "--hit": `${duration}ms`,
    "--gate-delay": `${gateDelay}ms`,
    "--chip-delay": `${weapon === "投石" ? 0 : gateDelay}ms`,
    "--push-x": `${incoming.x * 30}px`,
    "--push-y": `${incoming.y * 18}px`,
    "--lean": `${incoming.x * 8}deg`,
  } as CSSProperties;
  return (
    <FxViewport box={{ x: point.x - 232, y: point.y - 186, width: 464, height: 288 }} style={style}>
      <g transform={`translate(${point.x} ${point.y}) scale(1.12)`}>
        <g
          className="fx-siege-dust"
          fill="var(--color-paper-dim)"
          stroke="var(--color-match-wood-surface)"
          strokeWidth="4"
        >
          <path d="M-152 20Q-142 2 -115 1Q-121 -32 -87 -26Q-55 -53 -38 -7L37 4Q49 -54 81 -29Q104 -40 116 -6Q144 -6 153 19L100 27L30 15L-57 24L-84 14Z" />
          <path d="M-140 14Q-108 1 -69 7L-98 17ZM59 13L112 5L143 16Z" fill={LIGHT} stroke="none" />
        </g>
        {gate && <GateStrike />}
        {shield && (
          <g transform="translate(0 -14)">
            <g className="fx-city-shield">
              <ImpactShield broken={shield === "broken"} />
            </g>
          </g>
        )}
        <g transform={`rotate(${(Math.atan2(incoming.y, incoming.x) * 180) / Math.PI})`}>
          <g className="fx-siege-contact" strokeLinejoin="round">
            <path
              d="M-8 -7L-62 -68L-34 -20L-132 -48L-76 -13L-114 7L-33 8L-66 51L-7 13L19 1Z"
              fill={shield ? STEEL : BRASS}
              stroke={INK}
              strokeWidth={8}
            />
            <path d="M-77 -24L-11 -6L9 1L-42 18L-27 3L-75 1L-53 -8Z" fill={LIGHT} />
          </g>
        </g>
        {(gate || weapon === "投石") && <Fragments path={path} />}
      </g>
    </FxViewport>
  );
}
