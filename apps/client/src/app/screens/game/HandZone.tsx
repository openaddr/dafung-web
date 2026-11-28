// 手牌区留在右栏正文。签面随掷骰演出的揭示拍更新。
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
  const awaitingMyRoll =
    !autopilotOn &&
    snapshot.phase === "Playing" &&
    snapshot.turnPhase === "Roll" &&
    snapshot.activeIndex === viewSeat;
  const [revealedRoll, setRevealedRoll] = useState(snapshot.lastRoll);
  useEffect(() => onDiceSignReveal((die) => setRevealedRoll({ die })), []);
  return (
    <div className="handzone" data-testid={TESTIDS.handZone} inert={inert}>
      {showDiceFace && (
        <Tip
          tip={SIGN_TIP}
          testId={TESTIDS.diceFace}
          className={"diceseal" + (awaitingMyRoll ? " await" : "")}
        >
          {awaitingMyRoll ? "待" : revealedRoll ? SIGN_FACES[revealedRoll.die - 1] : "签"}
        </Tip>
      )}
      <div className="match-hand-contents">{children}</div>
    </div>
  );
}
