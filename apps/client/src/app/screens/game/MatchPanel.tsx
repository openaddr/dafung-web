// 组件收口：正文和底栏共用 Base UI Tabs，抉择临时接管正文。
import { Tabs } from "@base-ui/react/tabs";
import type { CSSProperties, ReactNode, Ref } from "react";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import type { ResourceTab } from "./PileButtons";
import "./match-panel.css";

interface MatchPanelProps {
  heading: ReactNode;
  children: ReactNode;
  /** 播报、资源和快查在同一正文视口保存各自的滚动位置。 */
  contentRef?: Ref<HTMLDivElement>;
  context?: ReactNode;
  onBroadcastScroll?: () => void;
  resourceTab: ResourceTab;
  onResourceTabChange: (tab: ResourceTab) => void;
  actions: ReactNode;
  restore: ReactNode;
  resources: ReactNode;
}

/** 右栏的正文可滚动，操作和资源入口固定在同一处。 */
export function MatchPanel({
  heading,
  children,
  contentRef,
  context,
  onBroadcastScroll,
  resourceTab,
  onResourceTabChange,
  actions,
  restore,
  resources,
}: MatchPanelProps) {
  return (
    <aside className="match-wing" aria-label="对局操作">
      {heading}
      <Tabs.Root className="match-panel" value={resourceTab} onValueChange={onResourceTabChange}>
        {context}
        <div
          ref={contentRef}
          className="match-panel-content"
          data-peek-scroll=""
          data-broadcast-scroll={onBroadcastScroll === undefined ? undefined : ""}
          tabIndex={onBroadcastScroll === undefined ? undefined : -1}
          onScroll={onBroadcastScroll}
        >
          {children}
        </div>
        {(actions != null || restore != null) && (
          <div className="match-panel-footer">
            {restore}
            {actions}
          </div>
        )}
        {resources}
      </Tabs.Root>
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
