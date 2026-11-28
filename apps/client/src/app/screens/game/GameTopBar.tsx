// 组件收口：设置与诸侯详情使用 Base UI Button。
import { Button } from "@base-ui/react/button";
import type { ReactNode } from "react";
import { formatMoney } from "@dafung/core/engine/money";
import { Sym } from "@app/screens/shared/Sym";
import { TESTIDS } from "./testids";

interface GameTopBarProps {
  children: ReactNode;
  round: number;
  targetNetWorth: number;
  overviewOpen: boolean;
  onOpenOverview: () => void;
  warUnread: number;
  onOpenSettings: () => void;
  settingsDisabled: boolean;
}

export function GameTopBar({
  children,
  round,
  targetNetWorth,
  warUnread,
  onOpenSettings,
  settingsDisabled,
  overviewOpen,
  onOpenOverview,
}: GameTopBarProps) {
  return (
    <header className="topbar" data-testid={TESTIDS.topBar}>
      <div className="topbtns">
        <Button
          type="button"
          data-testid={TESTIDS.settingsButton}
          aria-label={warUnread > 0 ? "设置，战报有新条目" : "设置"}
          aria-haspopup="dialog"
          onClick={onOpenSettings}
          disabled={settingsDisabled}
          className="tbtn"
        >
          <Sym name="settings" size={20} />
          {warUnread > 0 && (
            <i data-testid={TESTIDS.settingsUnreadDot} className="war-unread-dot" aria-hidden />
          )}
        </Button>
        <Button
          type="button"
          data-testid={TESTIDS.topbarOverview}
          aria-label="诸侯详情"
          aria-haspopup="dialog"
          aria-expanded={overviewOpen}
          onClick={onOpenOverview}
          className="tbtn"
        >
          <Sym name="overview" size={21} />
        </Button>
      </div>
      {children}
      <div className="match-goal">
        <span className="match-round">第 {round} 轮</span>
        <span className="match-goal-value">
          <span>目标</span> <strong>{formatMoney(targetNetWorth)}</strong>
        </span>
      </div>
    </header>
  );
}
