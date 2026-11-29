// 出牌阶段把右栏正文留给手牌。掷骰阶段的签面随演出揭示拍更新。
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { GameSnapshot } from "@app/store/gameStore";
import { onDiceSignReveal } from "@app/fx/DiceOverlay";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import { SIGN_TIP, Tip } from "./Tip";
import { TESTIDS } from "./testids";

interface HandZoneProps {
  inert: boolean;
  snapshot: GameSnapshot;
  viewSeat: number;
  autopilotOn: boolean;
  showDiceFace: boolean;
  children: ReactNode;
}

export function HandZone({
  inert,
  snapshot,
  viewSeat,
  autopilotOn,
  showDiceFace,
  children,
}: HandZoneProps) {
  const rolling = snapshot.phase === "Playing" && snapshot.turnPhase === "Roll";
  const awaitingMyRoll = rolling && !autopilotOn && snapshot.activeIndex === viewSeat;
  const [revealedRoll, setRevealedRoll] = useState(snapshot.lastRoll);
  useEffect(() => onDiceSignReveal((die) => setRevealedRoll({ die })), []);
  const diceFace = awaitingMyRoll ? "待" : revealedRoll ? SIGN_FACES[revealedRoll.die - 1] : null;
  return (
    <div className="handzone" data-testid={TESTIDS.handZone} inert={inert}>
      {showDiceFace && rolling && diceFace !== null && (
        <Tip
          tip={SIGN_TIP}
          testId={TESTIDS.diceFace}
          className={"diceseal" + (awaitingMyRoll ? " await" : "")}
        >
          {diceFace}
        </Tip>
      )}
      <div className="match-hand-contents">{children}</div>
    </div>
  );
}
