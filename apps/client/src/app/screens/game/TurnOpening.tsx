import { useLayoutEffect } from "react";
import { useFxStore } from "@app/fx/fxStore";
import { UI } from "@app/fx/timings";
import type { SeatView } from "@app/store/gameStore";
import type { SeatRoles } from "./seat-roles";
import { TESTIDS } from "./testids";

/** 本席可能已经能出牌，也可能还在看上一席行军。与回合旗同拍交接，不等待操作按钮。 */
export function useTurnOpening(
  { snapshot, seat, autopilotOn }: SeatView,
  { rows, visibleRound }: SeatRoles,
  interrupted: boolean,
) {
  const opening = useFxStore((s) => s.turnOpening);
  const turn = rows[seat].turn;
  const blocked = interrupted || autopilotOn || snapshot.players[seat].isBot;
  // 草选或提交时让位，撤选不重播。开始和截止均由播放器交付。
  useLayoutEffect(() => {
    if (blocked && opening) useFxStore.getState().retireTurnOpening(opening.event);
  }, [opening, blocked]);

  if (
    !turn ||
    !opening ||
    opening.display === "muted" ||
    opening.event.gameId !== snapshot.gameId ||
    opening.event.seat !== seat ||
    opening.event.turn !== turn.number
  )
    return { announcement: null, stamp: null };
  const title = turn.extra ? "你的额外回合" : "你的回合";
  return {
    announcement: `第${visibleRound}轮，第${turn.number}回合，${title}`,
    stamp: !blocked && opening.display !== "dismissed" && (
      <div
        key={turn.number}
        className="turn-opening"
        data-motion={opening.display === "motion" ? "" : undefined}
        style={{ animationDuration: `${UI.turnOpeningMs}ms` }}
        data-testid={TESTIDS.turnOpening}
        aria-hidden="true"
      >
        {title}
      </div>
    ),
  };
}
