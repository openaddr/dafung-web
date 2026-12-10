import { Button } from "@base-ui/react/button";
import type { CSSProperties, ReactNode, Ref } from "react";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import { TESTIDS } from "./testids";
import "./match-panel.css";

interface MatchPanelProps {
  children: ReactNode;
  /** 播报、资源和快查在同一正文视口保存各自的滚动位置。 */
  contentRef?: Ref<HTMLDivElement>;
  context?: ReactNode;
  broadcast?: { onScroll: () => void; onReturnToLatest?: () => void };
  actions: ReactNode;
  restore: ReactNode;
  resources: ReactNode;
}

/** 右栏的正文可滚动，操作和资源入口固定在同一处。 */
export function MatchPanel({
  children,
  contentRef,
  context,
  broadcast,
  actions,
  restore,
  resources,
}: MatchPanelProps) {
  return (
    <aside
      className="match-panel"
      aria-label="对局操作"
      style={{ ["--match-table-art" as string]: `url("${CITY_ART_URLS.table}")` }}
    >
      {context}
      <div
        ref={contentRef}
        className="match-panel-content"
        data-peek-scroll=""
        data-broadcast-scroll={broadcast === undefined ? undefined : ""}
        tabIndex={broadcast === undefined ? undefined : -1}
        onScroll={broadcast?.onScroll}
      >
        {children}
      </div>
      {broadcast?.onReturnToLatest !== undefined && (
        <Button
          type="button"
          className="note-btn match-panel-latest"
          data-testid={TESTIDS.broadcastLatest}
          onClick={broadcast.onReturnToLatest}
        >
          回到最新
        </Button>
      )}
      {(actions != null || restore != null) && (
        <div className="match-panel-footer">
          {restore}
          {actions}
        </div>
      )}
      {resources}
    </aside>
  );
}

export function MatchEventLine({
  colorIndex,
  title,
  detail,
}: {
  colorIndex: number;
  title: string;
  detail?: ReactNode;
}) {
  return (
    <div
      className="match-event-line"
      style={{ "--match-event-seat": rgba(playerColor(colorIndex)) } as CSSProperties}
    >
      <span role="status">{title}</span>
      {detail != null && <span>{detail}</span>}
    </div>
  );
}
