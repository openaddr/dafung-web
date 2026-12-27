import type { JinnangEffect } from "@dafung/core/engine/jinnang";

export type ActionArt = Extract<
  JinnangEffect["kind"],
  | "ambush"
  | "peek"
  | "skipDraw"
  | "stealTreasure"
  | "extraTurn"
  | "skillSwap"
  | "marchBonus"
  | "cityDamageBonus"
>;

const INK = "var(--color-bg-deep)";
const GOLD = "var(--color-gold-bright)";
const JADE = "var(--color-pawn-picked-edge)";
const LIGHT = "var(--color-pawn-picked-ring)";
const RED = "var(--color-danger)";
const IVORY = "var(--color-paper)";
const WOOD = "var(--color-match-wood-rim)";

/** 铁脊、刃口和红缨分层。交枪时两杆互为镜像，磨枪时让光顺着刃口走。 */
function Spear() {
  return (
    <g stroke={INK} strokeWidth={7}>
      <path d="M-8 98V-32H8V98Z" fill={WOOD} />
      <path d="M-2 90V-22" stroke={GOLD} strokeWidth={3} />
      <path
        d="M1 -30C-38 -26 -18 5 -55 17Q-30 20 -19 6L-22 26Q-3 14 6 -25Z"
        fill={RED}
        strokeWidth={5}
      />
      <path d="M-21 3L-8 -20" stroke={GOLD} strokeWidth={3} />
      <path d="M0 -124Q3 -99 24 -61L6 -30H-6L-24 -61Q-3 -99 0 -124Z" fill={IVORY} />
      <path d="M0 -103L16 -61L0 -38Z" fill={WOOD} stroke="none" />
      <path d="M-10 -30H10M-8 -17H8" stroke={GOLD} />
    </g>
  );
}

function Sparks() {
  return (
    <g className="fx-steel-sparks" fill={GOLD} stroke={INK} strokeWidth={2}>
      <path d="M-26 -23L-87 -71L-37 -17Z M-32 1L-108 11L-42 12Z M32 13L103 36L40 6Z M27 -24L69 -73L34 -17Z" />
      <path fill={IVORY} d="M-6 -38L7 -95L4 -33Z M31 -5L96 -22L42 1Z M-18 28L-49 74L-9 31Z" />
    </g>
  );
}

function Gleam() {
  return (
    <path
      className="fx-card-glint"
      d="M0 -43L8 -9L39 0L8 7L0 42L-8 7L-39 0L-8 -9Z"
      fill={IVORY}
      stroke={GOLD}
      strokeWidth={5}
    />
  );
}

/** 器物以落点为原点，各部件共用同一次出牌的时钟。 */
export function JinnangArt({ art }: { art: ActionArt }) {
  switch (art) {
    case "peek":
      return (
        <g className="fx-spy-eye" stroke={INK} strokeWidth={10}>
          <path d="M-96 0Q0 -106 96 0Q0 106 -96 0Z" fill={IVORY} />
          <g className="fx-spy-pupil">
            <circle r={34} fill={GOLD} />
            <circle r={17} fill={INK} />
            <circle cx={-13} cy={-12} r={8} fill={IVORY} stroke="none" />
          </g>
          <path d="M-43 -56L-53 -74M0 -69V-91M43 -56L53 -74" fill="none" />
        </g>
      );
    case "skipDraw":
      return (
        <g stroke={INK} strokeWidth={8}>
          <g className="fx-grain-top">
            <path
              d="M-64 25Q-77 -7 -26 -38L-43 -79Q0 -62 39 -79L21 -40Q48 -29 52 -21Z"
              fill={GOLD}
            />
            <path d="M-32 -41H27M-19 -39L-32 -20M11 -39L22 -26" fill="none" />
          </g>
          <path
            className="fx-grain-base"
            d="M-62 26L54 -22Q99 67 26 66H-20Q-58 66 -62 26Z"
            fill={WOOD}
          />
          <path
            className="fx-grain-scatter"
            d="M-53 2l-9 -3M-31 -8l-1 10M-1 -20l5 8 M26 -35l10 2 M61 -55l8 -4"
            stroke={IVORY}
            strokeWidth={11}
          />
          <path className="fx-grain-cut" d="M-105 54L105 -56L34 -2Z" stroke={RED} fill={IVORY} />
        </g>
      );
    case "stealTreasure":
      return (
        <g stroke={INK} strokeWidth={8}>
          <path d="M-13 19L-26 82L0 69L25 81L12 18Z" fill={RED} />
          <circle cy={-18} r={53} fill={JADE} />
          <circle cy={-18} r={38} stroke={LIGHT} fill="none" />
          <circle cy={-18} r={17} fill={GOLD} />
          <g transform="translate(39 -52)">
            <Gleam />
          </g>
        </g>
      );
    case "ambush":
      return (
        <>
          <g className="fx-stop-ring" stroke={INK} fill="none" strokeWidth={12}>
            <path d="M-77 -38A86 86 0 1 1 -76 40" />
            <circle r={86} stroke={RED} strokeWidth={7} />
          </g>
          {[-1, 1].map((side) => (
            <g key={side} transform={`scale(${side} 1)`}>
              <g className="fx-block-blade">
                <Spear />
              </g>
            </g>
          ))}
          <Sparks />
          <Gleam />
        </>
      );
    case "skillSwap":
      return (
        <g stroke={INK} strokeWidth={8}>
          {[-1, 1].map((side) => (
            <g key={side} transform={`scale(${side} 1)`}>
              <g className="fx-skill-choice">
                <rect
                  x={-36}
                  y={-68}
                  width={78}
                  height={126}
                  rx={7}
                  fill={side === 1 ? JADE : RED}
                />
                <path d="M2 -40L25 -4L2 29L-21 -4Z" fill={GOLD} stroke={IVORY} strokeWidth={5} />
              </g>
            </g>
          ))}
        </g>
      );
    case "extraTurn":
      return (
        <>
          <g className="fx-extra-turn">
            <path
              d="M-55 60A82 82 0 1 1 74 37L99 27L58 86L34 18L56 32A61 61 0 1 0 -43 43Z"
              fill={GOLD}
              stroke={INK}
              strokeWidth={7}
            />
          </g>
          <rect
            x={-36}
            y={-38}
            width={72}
            height={72}
            rx={6}
            stroke={INK}
            strokeWidth={8}
            fill={RED}
          />
          <path d="M-19 -21H19V17H-19V-4H0V-17" stroke={GOLD} strokeWidth={8} fill="none" />
        </>
      );
    case "marchBonus":
      return (
        <g className="fx-speed-order">
          <path d="M-114 -29H-40M-127 0H-23M-106 29H-40" stroke={INK} strokeWidth={11} />
          {[-42, 14].map((x) => (
            <path
              key={x}
              transform={`translate(${x} 0)`}
              d="M-27 -56L14 -55L61 0L14 55L-27 56L17 0Z"
              fill={GOLD}
              stroke={INK}
              strokeWidth={8}
            />
          ))}
        </g>
      );
    case "cityDamageBonus":
      return (
        <g transform="rotate(51) translate(0 33)">
          <Spear />
          <path
            className="fx-hone-edge"
            d="M-15 -47L-23 -61L0 -120"
            stroke={GOLD}
            fill="none"
            strokeWidth={8}
            pathLength={1}
          />
          <g className="fx-hone">
            <path d="M-40 -28L-9 -25L-5 25L-38 28Z" stroke={INK} strokeWidth={6} fill={WOOD} />
            <path d="M-32 -20L-18 -17L-16 11Z" fill={IVORY} />
            <Sparks />
            <Gleam />
          </g>
        </g>
      );
  }
}
