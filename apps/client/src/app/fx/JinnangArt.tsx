import type { JinnangEffect } from "@dafung/core/engine/jinnang";

export type ActionArt =
  | Extract<
      JinnangEffect["kind"],
      | "ambush"
      | "peek"
      | "dismantle"
      | "skipDraw"
      | "stealTreasure"
      | "extraTurn"
      | "skillSwap"
      | "marchBonus"
      | "cityDamageBonus"
    >
  | "emptyGrip";

const INK = "var(--color-bg-deep)";
const GOLD = "var(--color-gold-bright)";
const JADE = "var(--color-pawn-picked-edge)";
const LIGHT = "var(--color-pawn-picked-ring)";
const RED = "var(--color-danger)";
const IVORY = "var(--color-paper)";
const WOOD = "var(--color-match-wood-rim)";

/** 铁脊、刃口和红缨分层。交枪时两杆互为镜像，磨枪时让光顺着刃口走。 */
export function Spear() {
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
    case "dismantle":
    case "emptyGrip":
      return (
        <g stroke={INK} strokeWidth={7}>
          <path d="M-10 -105H10V-38H-10Z" fill={RED} />
          {[-1, 1].map((side) => (
            <g key={side} transform={`scale(${side} 1)`}>
              <g className="fx-hook">
                <path d="M0 -54Q108 -46 89 37L30 76L48 35L61 24Q69 -17 0 -18Z" fill={GOLD} />
                <path d="M22 -43Q88 -29 76 22L55 46" fill="none" stroke={IVORY} strokeWidth={5} />
              </g>
            </g>
          ))}
          <circle cy={-39} r={26} fill={WOOD} />
          <circle cy={-39} r={12} fill={GOLD} strokeWidth={5} />
        </g>
      );
    case "peek":
      return (
        <g stroke={INK} strokeWidth={8}>
          <path d="M-102 2Q-17 -101 102 -4L73 -4Q8 -56 -65 0Z" fill={GOLD} />
          <g className="fx-spy-eye">
            <path d="M-103 3Q-10 -89 103 -4Q7 98 -103 3Z" fill={IVORY} />
            <g className="fx-spy-pupil">
              <circle r={37} fill={GOLD} />
              <circle r={24} fill={INK} stroke="none" />
              <path d="M-29 0Q-19 29 6 26" fill="none" stroke={WOOD} strokeWidth={5} />
              <circle cx={-11} cy={-13} r={9} fill={IVORY} stroke="none" />
            </g>
          </g>
          <path d="M-94 -33Q-27 -83 25 -62L7 -73Q46 -71 91 -40Q37 -115 -44 -72Z" fill={GOLD} />
          <path d="M-47 50L0 66L46 48L1 80Z" fill={GOLD} strokeWidth={5} />
          <path
            className="fx-spy-ray"
            d="M-123 0L0 -9L123 0L0 9Z"
            fill={IVORY}
            stroke={GOLD}
            strokeWidth={3}
          />
        </g>
      );
    case "skipDraw":
      return (
        <g stroke={INK} strokeWidth={8}>
          <g className="fx-grain-top">
            <path
              d="M-67 38Q-81 1 -26 -41L-46 -82L-18 -72L2 -89L21 -71L44 -81L23 -42Q46 -28 59 -27Z"
              fill={GOLD}
            />
            <path
              d="M-3 -42L-14 -67M9 -44L20 -65M-17 -37L-38 -6M10 -38L24 -21"
              fill="none"
              stroke={WOOD}
              strokeWidth={7}
            />
            <path d="M-33 -45L29 -48L31 -36L-30 -33Z" fill={RED} strokeWidth={6} />
            <path
              d="M-55 20L41 -28"
              fill="none"
              stroke={IVORY}
              strokeDasharray="8 13"
              strokeWidth={5}
            />
          </g>
          <g className="fx-grain-base">
            <path d="M-67 38L59 -27Q105 52 45 70Q-53 89 -67 38Z" fill={WOOD} />
            <path d="M-49 38L55 -14Q67 12 52 25Q20 53 -49 38Z" fill={GOLD} stroke="none" />
            <path
              d="M-30 57Q32 69 55 38"
              stroke={INK}
              strokeDasharray="8 14"
              strokeWidth={5}
              fill="none"
            />
          </g>
          <g className="fx-grain-scatter" fill={GOLD} strokeWidth={4}>
            <path d="M-69 14q21 -8 16 13q-18 4 -16 -13 M-30 12q6 -20 17 -5q-7 18 -17 5 M-4 -26q19 1 13 18q-15 -1 -13 -18 M32 -10q-2 -21 16 -17q-1 16 -16 17 M57 -49q3 -18 17 -11q-4 16 -17 11" />
          </g>
          <g className="fx-grain-cut">
            <path d="M-114 72L-51 23L-71 30L116 -71L56 -24L80 -32Z" fill={RED} strokeWidth={5} />
            <path d="M-83 48L70 -39L-5 9Z" fill={IVORY} stroke="none" />
          </g>
        </g>
      );
    case "stealTreasure":
      return (
        <g stroke={INK} strokeWidth={8}>
          <g className="fx-jade-knot">
            <path d="M-12 23L-30 91L-8 76L-2 91L30 81L13 23Z" fill={RED} />
            <path d="M-15 52H14" stroke={GOLD} />
          </g>
          <circle cy={-14} r={66} fill={GOLD} />
          <circle cy={-14} r={54} fill={JADE} strokeWidth={6} />
          <path
            d="M-44 -10A45 45 0 0 1 6 -58M44 -19A45 45 0 0 1 -7 30"
            fill="none"
            stroke={LIGHT}
          />
          <circle cy={-14} r={22} stroke={GOLD} fill={INK} />
          <g transform="translate(41 -58)">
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
                <path d="M-42 -55 -27 -72H27L42 -55V68H-42Z" fill={side === 1 ? JADE : RED} />
                <path
                  d="M-30 -49 -20 -60H20L30 -49V56H-30Z"
                  stroke={GOLD}
                  strokeWidth={5}
                  fill="none"
                />
                <circle cy={-44} r={6} fill={INK} stroke="none" />
                <path
                  d="M0 -28 22 0 0 29 -22 0Z"
                  fill={side === 1 ? LIGHT : GOLD}
                  strokeWidth={5}
                />
                <path d="M-12 42H12" stroke={IVORY} strokeWidth={6} />
              </g>
            </g>
          ))}
          <Gleam />
        </g>
      );
    case "extraTurn":
      return (
        <g stroke={INK} strokeWidth={8}>
          <g className="fx-extra-turn">
            <path
              d="M-64 58A89 89 0 1 1 79 42L108 31 58 99 40 21 60 36A68 68 0 1 0 -48 54Z"
              fill={GOLD}
            />
            <path d="M-72 -28A77 77 0 0 1 54 -56" fill="none" stroke={IVORY} strokeWidth={6} />
          </g>
          <g className="fx-imperial-seal">
            <path d="M-39 -28 -24 -47H26L42 -28V39H-39Z" fill={GOLD} />
            <path d="M-19 -47V-58H18V-47M-35 -30H36" fill={RED} />
            <rect x={-36} y={-25} width={75} height={61} rx={4} fill={RED} strokeWidth={4} />
            <path d="M-22 -10H24V21H-22V6H3V-9" stroke={IVORY} strokeWidth={8} fill="none" />
          </g>
        </g>
      );
    case "marchBonus":
      return (
        <g className="fx-speed-order" stroke={INK} strokeWidth={7}>
          <path
            d="M-126 -61 -82 -44 -29 -53 -8 -23 -75 -21ZM-130 49 -71 18 -21 21 -32 48 -76 39Z"
            fill={RED}
          />
          <path d="M-108 -14H45V14H-108ZM-120 -24H-95V24H-120Z" fill={GOLD} />
          <path d="M-69 -18H-41V18H-69Z" fill={JADE} />
          <path d="M-29 -58H9L69 0 9 58H-29L26 0Z" fill={GOLD} />
          <path d="M32 -63 126 0 32 63 74 0Z" fill={GOLD} />
          <path d="M74 0 32 -63 126 0ZM26 0 -29 -58H9L69 0Z" stroke="none" fill={IVORY} />
          <path d="M-26 -55 27 0 -26 55M33 -62 74 0 33 62" fill="none" />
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
