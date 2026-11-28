import type { ReactNode, Ref } from "react";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import "./match-panel.css";

interface MatchPanelProps {
  children: ReactNode;
  /** 页签和快查在同一正文视口保存各自的滚动位置。 */
  contentRef?: Ref<HTMLDivElement>;
  actions: ReactNode;
  restore: ReactNode;
  resources: ReactNode;
}

/** 右栏的正文可滚动，操作和资源入口固定在同一处。 */
export function MatchPanel({ children, contentRef, actions, restore, resources }: MatchPanelProps) {
  return (
    <aside
      className="match-panel"
      aria-label="对局操作"
      style={{ ["--match-table-art" as string]: `url("${CITY_ART_URLS.table}")` }}
    >
      <div ref={contentRef} className="match-panel-content" data-peek-scroll="">
        {children}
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
