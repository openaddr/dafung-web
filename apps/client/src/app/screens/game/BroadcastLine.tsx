import type { CSSProperties, ReactNode } from "react";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import type { BoardSeat } from "@dafung/core/protocol/seat-queries";
import "./recent-broadcast.css";

export interface BroadcastLineSummary {
  seat?: Pick<BoardSeat, "guohao" | "colorIndex"> | "轮";
  title: ReactNode;
  secondary?: ReactNode;
  figure?: ReactNode;
  figureColor?: "text-attr-cash" | "text-danger";
}

export function BroadcastLineCopy({
  seat,
  title,
  secondary,
  figure,
  figureColor,
  expandable,
}: BroadcastLineSummary & { expandable?: boolean }) {
  const colors =
    seat !== undefined && seat !== "轮"
      ? ({
          "--broadcast-seat": rgba(playerColor(seat.colorIndex)),
          "--broadcast-seat-text": rgba(playerSealText(seat.colorIndex)),
        } as CSSProperties)
      : undefined;
  return (
    <>
      <span className="broadcast-seat" style={colors}>
        {seat === "轮" ? seat : seat?.guohao}
      </span>
      <span className="broadcast-copy">
        <span>{title}</span>
        {secondary != null && <span className="broadcast-secondary">{secondary}</span>}
      </span>
      {(figure != null || expandable) && (
        <span className="broadcast-edge">
          {figure != null && <span className={figureColor}>{figure}</span>}
          {expandable && <span className="broadcast-chevron" aria-hidden="true" />}
        </span>
      )}
    </>
  );
}

export function BroadcastStatus({
  testId,
  ...summary
}: BroadcastLineSummary & { testId?: string }) {
  return (
    <div className="broadcast-line broadcast-status" data-testid={testId}>
      <BroadcastLineCopy {...summary} />
    </div>
  );
}
