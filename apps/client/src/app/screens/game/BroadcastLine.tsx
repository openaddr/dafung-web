import type { CSSProperties, ReactNode } from "react";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { BoardSeat } from "@dafung/core/protocol/seat-queries";

export interface BroadcastLineSummary {
  seat?: Pick<BoardSeat, "guohao" | "colorIndex"> | "轮";
  title: ReactNode;
  secondary?: ReactNode;
  figure?: ReactNode;
  figureColor?: "text-attr-cash" | "text-danger";
}

export function BroadcastSeat({ seat }: Pick<BroadcastLineSummary, "seat">) {
  let colors: CSSProperties | undefined;
  if (seat !== undefined && seat !== "轮") {
    const { fill, ink } = playerSealPaint(seat.colorIndex);
    colors = {
      "--broadcast-seat": rgba(fill),
      "--broadcast-seat-text": rgba(ink),
    } as CSSProperties;
  }
  return (
    <span className="broadcast-seat" style={colors}>
      {seat === "轮" ? seat : seat?.guohao}
    </span>
  );
}

export function BroadcastChevron() {
  return <span className="broadcast-chevron" aria-hidden="true" />;
}

export function BroadcastLineCopy({
  seat,
  title,
  secondary,
  figure,
  figureColor,
  expandable,
}: BroadcastLineSummary & { expandable?: boolean }) {
  return (
    <>
      <BroadcastSeat seat={seat} />
      <span className="broadcast-copy">
        <span>{title}</span>
        {secondary != null && <span className="broadcast-secondary">{secondary}</span>}
      </span>
      {(figure != null || expandable) && (
        <span className="broadcast-edge">
          {figure != null && <span className={figureColor}>{figure}</span>}
          {expandable && <BroadcastChevron />}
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
