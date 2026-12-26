import type { JinnangEffect } from "@dafung/core/engine/jinnang";
import { rgba, Theme } from "@dafung/core/engine/theme";

export type ActionArt =
  | Extract<
      JinnangEffect["kind"],
      | "ambush"
      | "peek"
      | "skipDraw"
      | "stealTreasure"
      | "extraTurn"
      | "skillSwap"
      | "marchBonus"
      | "cityDamageBonus"
      | "fortify"
      | "purify"
    >
  | "mend"
  | "reinforce";

const INK = "var(--color-bg-deep)";
const GOLD = "var(--color-gold-bright)";
const JADE = "var(--color-pawn-picked-edge)";
const LIGHT = "var(--color-pawn-picked-ring)";
const RED = "var(--color-danger)";
const IVORY = "var(--color-paper)";
const WOOD = "var(--color-match-wood-rim)";

function Spear() {
  return (
    <g stroke={INK} strokeWidth={7}>
      <path d="M-7 99V-36H7V99Z" fill={WOOD} />
      <path d="M0 -38Q-42 -26 -32 22L-20 6L-18 29L7 -31Z" fill={RED} />
      <path d="M0 -110L20 -58L0 -29L-20 -58Z" fill={IVORY} />
      <path d="M0 -93V-44L13 -59Z" stroke="none" fill={WOOD} />
      <path d="M-10 -32H10" stroke={GOLD} />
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
          <g className="fx-block-blade">
            <Spear />
          </g>
          <g transform="scale(-1 1)">
            <g className="fx-block-blade">
              <Spear />
            </g>
          </g>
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
        <g transform="rotate(39)">
          <Spear />
          <g className="fx-hone">
            <Gleam />
          </g>
        </g>
      );
    case "fortify":
      return (
        <g className="fx-fortify">
          <path
            d="M0 -86Q37 -60 77 -60Q81 49 0 89Q-81 49 -77 -60Q-37 -60 0 -86Z"
            fill={IVORY}
            stroke={INK}
            strokeWidth={10}
          />
          <path
            d="M0 -62L55 -43Q52 30 0 64Q-52 30 -55 -43Z"
            fill="var(--color-defense-shield)"
            stroke={INK}
            strokeWidth={6}
          />
          <path d="M0 -54L44 -36Q42 17 0 53Z" fill={INK} opacity={0.45} />
          <path d="M0 -29L21 -2L0 31L-21 -2Z" fill={IVORY} />
        </g>
      );
    case "mend":
      return (
        <g stroke={INK} strokeWidth={8}>
          <path d="M-92 34H55V73H-92Z M-24 34V73" fill={LIGHT} />
          <g transform="translate(53 23)">
            <g className="fx-repair-hammer">
              <path d="M-9 -98H10V30H-9Z" fill={WOOD} />
              <rect x={-47} y={-109} width={94} height={45} rx={6} fill={GOLD} />
              <path d="M-27 -106V-67M27 -105V-67" />
            </g>
          </g>
          <g transform="translate(-39 26)">
            <Gleam />
          </g>
        </g>
      );
    case "reinforce":
      return (
        <g stroke={INK} strokeWidth={8}>
          {[-1, 1, 0].map((side) => (
            <g
              key={side}
              transform={`translate(${side * 43} ${Math.abs(side) * 15 - 12}) rotate(${side * 20})`}
            >
              <g className="fx-aid-flag">
                <path d="M-22 -73V65" strokeWidth={13} />
                <path
                  d="M-20 -63Q17 -82 50 -60L31 -31L50 -5Q16 -23 -20 -4Z"
                  fill={side === 0 ? JADE : LIGHT}
                />
                <path d="M-5 -37H22M9 -50V-24" stroke={side === 0 ? IVORY : JADE} />
              </g>
            </g>
          ))}
        </g>
      );
    case "purify":
      return (
        <g strokeWidth={7} strokeLinejoin="round">
          <path
            className="fx-doused"
            d="M-42 32Q-71 0 -39 -37L-24 -7Q-47 -52 6 -88Q4 -39 35 -12L42 -41Q73 1 36 32Z"
            fill={rgba(Theme.cityArt.fireHalo)}
            stroke={rgba(Theme.cityArt.burning.flame)}
          />
          <path
            className="fx-quench"
            d="M-107 12Q-51 48 -5 -2Q59 -76 97 -20Q61 -35 55 -7Q53 17 93 1Q1 112 -107 12Z"
            stroke={JADE}
            fill={LIGHT}
          />
          <path
            className="fx-card-glint"
            d="M-39 -24l-18 -18 M-4 -41L0 -71 M33 -37l12 -20"
            stroke={IVORY}
            strokeWidth={12}
          />
        </g>
      );
  }
}
