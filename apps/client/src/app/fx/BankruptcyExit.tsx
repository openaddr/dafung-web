import { CapitalFlag } from "@app/components/board/CapitalFlag";
import { PawnFace } from "@app/components/board/TokenLayer";
import { useFxStore } from "./fxStore";
import "./bankruptcy-exit.css";

/** 出局者已交还槽位。旧棋与旗只在演出层退场，不参与同城选席和行军。 */
export function BankruptcyExit() {
  const exit = useFxStore((s) => s.bankruptcyExit);
  if (exit === null) return null;
  const { event, fallMs, settleMs } = exit;
  return (
    <div
      key={event.playerId}
      className="fx-bankruptcy-exit"
      style={{ left: event.x, top: event.y, animationDuration: `${settleMs}ms` }}
    >
      <svg
        className="fx-falling-flag"
        viewBox="-4 -43 35 49"
        style={{ animationDuration: `${fallMs}ms` }}
      >
        <CapitalFlag level={1} />
      </svg>
      <PawnFace player={event} />
    </div>
  );
}
