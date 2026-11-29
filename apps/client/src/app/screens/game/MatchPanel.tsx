import type { CSSProperties, ReactNode, Ref } from "react";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import "./match-panel.css";

interface MatchPanelProps {
  children: ReactNode;
  /** 页签和快查在同一正文视口保存各自的滚动位置。 */
  contentRef?: Ref<HTMLDivElement>;
  eventContext?: ReactNode;
  event?: { key: string; content: ReactNode; coversContent?: boolean } | null;
  prioritizeContent: boolean;
  actions: ReactNode;
  restore: ReactNode;
  resources: ReactNode;
}

/** 右栏的正文可滚动，操作和资源入口固定在同一处。 */
export function MatchPanel({
  children,
  contentRef,
  eventContext,
  event,
  prioritizeContent,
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
      {eventContext}
      {event != null && !prioritizeContent && (
        <div
          key={event.key}
          className="match-panel-event"
          data-expanded={event.coversContent || undefined}
        >
          {event.content}
        </div>
      )}
      <div
        ref={contentRef}
        className="match-panel-content"
        data-peek-scroll=""
        data-covered={event?.coversContent || undefined}
        inert={event?.coversContent}
      >
        {children}
        {prioritizeContent && event?.content}
      </div>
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
