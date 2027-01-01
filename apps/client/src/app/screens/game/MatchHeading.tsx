// 组件收口：菜单与玩家详情使用 Base UI Button。只有两处完整触区都足够时才移到左缺口两端。
import { Button } from "@base-ui/react/button";
import { useLayoutEffect, useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { BoardSeat } from "@dafung/core/protocol/seat-queries";
import {
  hasOpenGameDialog,
  useDialogAccessoryHost,
  useGameDialogOpen,
} from "@app/hooks/dialog-stack";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { Sym } from "@app/screens/shared/Sym";
import { submissionStatus, type DecisionReceipt, type NextStep } from "./decision-status";
import { TESTIDS } from "./testids";

export function missingFocus() {
  const current = document.activeElement;
  return (
    current === null ||
    current === document.body ||
    current.closest("[hidden], [inert], :disabled") !== null
  );
}

/** 原操作已撤下时才回到当前页。保留应答、查阅和有效草选各自恢复的焦点。 */
export function focusResourceTab(panel: HTMLElement) {
  if (!panel.isConnected || !missingFocus() || hasOpenGameDialog()) return;
  const selected = panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (selected && !selected.closest("[hidden], [inert]")) selected.focus({ preventScroll: true });
}

/** 临时抉择接在应答之后时，先读题头。交还操作时先让原查阅处还焦。 */
export function useDecisionHeading(
  layout: RefObject<HTMLDivElement | null>,
  point: string | null,
  suspended: boolean,
) {
  const heading = useRef<HTMLHeadingElement>(null);
  const occupied = useRef(false);
  useLayoutEffect(() => {
    if (point !== null && missingFocus() && !hasOpenGameDialog())
      heading.current!.focus({ preventScroll: true });
    if (occupied.current && !suspended) {
      const panel = layout.current!.querySelector<HTMLElement>(".match-panel")!;
      queueMicrotask(() => focusResourceTab(panel));
    }
    occupied.current = suspended;
  }, [layout, point, suspended]);
  return heading;
}

interface MatchHeadingProps {
  children?: ReactNode;
  round: number | null;
  turnLabel: string | null;
  player: BoardSeat;
  decisionPlayer: BoardSeat | null;
  location: string | null;
  overviewOpen: boolean;
  reactionEntry: ReactElement | null;
  onOpenOverview: () => void;
  onCancelLocation?: () => void;
  onReturnToLatest?: () => void;
  warUnread: number;
  onOpenSettings: () => void;
  settingsDisabled: boolean;
  responding: boolean;
}

export function MatchSeal({ player }: { player: Pick<BoardSeat, "guohao" | "colorIndex"> }) {
  const paint = playerSealPaint(player.colorIndex);
  return (
    <span
      className="match-actor"
      data-long={player.guohao.length > 1 || undefined}
      style={{ backgroundColor: rgba(paint.fill), color: rgba(paint.ink) }}
    >
      {player.guohao}
    </span>
  );
}

export function MatchHeading({
  children,
  round,
  turnLabel,
  player,
  decisionPlayer,
  location,
  warUnread,
  onOpenSettings,
  settingsDisabled,
  overviewOpen,
  onOpenOverview,
  onCancelLocation,
  onReturnToLatest,
  reactionEntry,
  responding,
}: MatchHeadingProps) {
  const accessory = useDialogAccessoryHost();
  const dialogOpen = useGameDialogOpen();
  const inlineReaction = dialogOpen ? null : reactionEntry;
  const menuTouch = useButtonTouch(settingsDisabled || responding || dialogOpen);
  const overviewLabel = [
    onCancelLocation ? "取消定位" : "玩家详情",
    (onCancelLocation || !turnLabel) && player.guohao,
    turnLabel,
    location,
    !turnLabel && round !== null && `第${round}轮`,
    decisionPlayer && `当前行动，${decisionPlayer.guohao}`,
  ]
    .filter(Boolean)
    .join("，");
  return (
    <header className="match-heading">
      {!responding && (
        <div className="match-tools">
          <Button
            {...menuTouch}
            type="button"
            data-testid={TESTIDS.settingsButton}
            aria-label={warUnread > 0 ? "对局菜单与设置，战报有新条目" : "对局菜单与设置"}
            aria-haspopup="dialog"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              onOpenSettings();
            }}
            disabled={settingsDisabled}
            className="match-menu"
          >
            <Sym name="overview" size={26} />
            {warUnread > 0 && (
              <i data-testid={TESTIDS.settingsUnreadDot} className="war-unread-dot" aria-hidden />
            )}
          </Button>
          <Button
            type="button"
            data-testid={onCancelLocation ? TESTIDS.seatLocateCancel : TESTIDS.topbarOverview}
            aria-label={overviewLabel}
            aria-haspopup={onCancelLocation ? undefined : "dialog"}
            aria-expanded={onCancelLocation ? undefined : overviewOpen}
            onClick={onCancelLocation ? onCancelLocation : onOpenOverview}
            className="match-overview"
          >
            <span
              className="match-identity"
              data-located={onCancelLocation !== undefined || undefined}
            >
              <MatchSeal player={player} />
              {round !== null && <span>{round}轮</span>}
            </span>
            {location !== null && <span className="match-location">{location}</span>}
            {onCancelLocation && <Sym name="close" size={12} />}
          </Button>
        </div>
      )}
      {decisionPlayer !== null && (
        <span
          className="match-decision-seat"
          data-separate={decisionPlayer.id !== player.id || undefined}
          aria-hidden
        >
          <MatchSeal player={decisionPlayer} />
        </span>
      )}
      {inlineReaction === null && onReturnToLatest !== undefined && (
        <Button
          type="button"
          className="match-panel-latest"
          data-testid={TESTIDS.broadcastLatest}
          onClick={onReturnToLatest}
        >
          回到最新
        </Button>
      )}
      {inlineReaction ?? children}
      {accessory !== null && reactionEntry !== null && createPortal(reactionEntry, accessory)}
    </header>
  );
}

/** 应答区、右翼抉择和卷轴的回执原位替换题名，读屏保留后续状态。 */
export function SubmissionStatus({ receipt }: { receipt: NonNullable<DecisionReceipt> }) {
  const { label, suffix } = submissionStatus(receipt);
  return (
    <span className="decision-receipt" data-receipt={receipt}>
      {label}
      <span className="sr-only">{suffix}</span>
    </span>
  );
}

/** 复用题头尚未被操作占用的空间，读屏由常驻沙盘实时区统一负责。 */
export function DecisionProgress({ step }: { step: NextStep | null }) {
  if (step === null || step.label === null) return null;
  return (
    <span className="match-waiting" data-testid={TESTIDS.decisionProgress}>
      <span className={step.receipt && "decision-receipt"} data-receipt={step.receipt}>
        {step.confirmation && <span className="sr-only">{step.confirmation}</span>}
        {step.label}
      </span>
      {step.detail && <span>{step.detail}</span>}
    </span>
  );
}
