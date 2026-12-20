import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { Button } from "@base-ui/react/button";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { getAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import type { BroadcastGroup } from "@app/fx/recent-broadcast";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { ReactionCountdown } from "./ReactionCountdown";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";
import type { RackPreviewStore } from "./use-hand-rack-gesture";
import "./reaction-banner.css";

interface ReactionBannerProps {
  preview: RackPreviewStore;
  deadlineAt: number;
  durationMs: number;
  expired: boolean;
  confirmEnabled: boolean;
  locked: boolean;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onDecline: () => void;
  onMute: () => void;
}

const REACTION_REMINDER_LEAD_MS = 3000;

/** 跟本座的实际问询计时。作用域保留到权威换窗，重连和暂锁时撤掉在途提醒。 */
export function useReactionReminder(scope: string | null, answerDeadlineAt: number | null): void {
  const current = useRef<{
    scope: string;
    opened: boolean;
    armed: boolean;
    warned: boolean;
  } | null>(null);

  useEffect(() => {
    const audio = getAudio();
    if (scope !== (current.current?.scope ?? null)) {
      // 本席问询可先于排队中的公开牌面出现。
      if (scope !== null) useFxStore.getState().cancelHandDraw();
      audio.stop("reaction", "fade");
      current.current =
        scope === null ? null : { scope, opened: false, armed: false, warned: false };
    }
    const reminder = current.current;
    if (reminder === null) return;
    let timeout: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timeout);
      const hidden = document.visibilityState === "hidden";
      if (hidden) reminder.opened = true;
      if (hidden || answerDeadlineAt === null) {
        reminder.armed = false;
        audio.stop("reaction", hidden ? "immediate" : "fade");
        return;
      }
      const remaining = answerDeadlineAt - performance.now();
      if (remaining <= 0) {
        reminder.armed = false;
        audio.stop("reaction", "fade");
        return;
      }
      if (!reminder.opened) {
        reminder.opened = true;
        audio.play("reactionOpen");
      }
      if (remaining > REACTION_REMINDER_LEAD_MS && !reminder.warned) {
        reminder.armed = true;
        timeout = setTimeout(update, Math.max(1, remaining - REACTION_REMINDER_LEAD_MS));
        return;
      }
      if (reminder.armed) {
        reminder.armed = false;
        reminder.warned = true;
        audio.play("reactionTick");
      }
      timeout = setTimeout(update, Math.max(1, remaining));
    };
    const onVisibilityChange = () => {
      reminder.armed = false;
      update();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    update();
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearTimeout(timeout);
    };
  }, [scope, answerDeadlineAt]);
}

/** 新窗已接管亮牌。只摘同回合紧邻的上一件行动，沿用播报里实际打出的识破和终判。 */
export function previousCounterReceipt(
  groups: readonly BroadcastGroup[],
  turn: number,
  board: SeatBoard,
) {
  const prior = groups.find((group) => group.kind === "turn" && group.turn === turn)?.actions[1];
  if (!prior?.verdict) return null;
  const { verdict, receipts, targets } = prior;
  const result = receipts.find((row) => row.kind === "notice" && row.seq === verdict.seq);
  if (result?.kind !== "notice") throw new Error("识破结算缺少原计判词");
  const order = verdict.before.flatMap((row) =>
    row.kind === "notice" && row.response?.kind === "played"
      ? [board.seats[row.response.seat].guohao]
      : [],
  );
  const damage = receipts.flatMap((row) =>
    row.kind === "city" && row.damageLoss
      ? [`${board.cities[row.tileIndex].tile.name} ${row.damageLoss}`]
      : [],
  );
  return (
    <div className="counter-receipt" role="status" aria-label="上次识破结果">
      <div>{result.text}</div>
      {damage.length ? damage.join("、") : [targets, result.prevented].filter(Boolean).join(" · ")}
      {order.length > 1 && <div>识破顺序 {order.join("→")}</div>}
    </div>
  );
}

export function ReactionAnnouncement({
  text,
  range,
  pending,
  onMinimize,
}: {
  text: string;
  range: string;
  pending: boolean;
  onMinimize: () => void;
}) {
  const touch = useButtonTouch(pending);
  const [first, ...details] = range.split("\n");
  return (
    <div className="reaction-request">
      <div data-testid={TESTIDS.reactionText} role="status">
        <h2 className="reaction-request-title" tabIndex={-1}>
          {text}
        </h2>
        <div className="reaction-range">
          <span>
            {first}
            {details.length > 0 && "\n"}
          </span>
          {details.length > 0 && <span>{details.join("\n")}</span>}
        </div>
      </div>
      <Button
        {...touch}
        type="button"
        className="dialog-control reaction-minimize"
        data-testid={TESTIDS.reactionMinimize}
        aria-label="暂收响应窗"
        disabled={pending}
        onClick={onMinimize}
      >
        <DialogControlIcon name="minus" />
      </Button>
    </div>
  );
}

export function ReactionBanner({
  preview,
  deadlineAt,
  durationMs,
  expired,
  confirmEnabled,
  locked,
  pending,
  error,
  onConfirm,
  onDecline,
  onMute,
}: ReactionBannerProps) {
  const holding = useStore(preview, ({ card }) => card !== null);
  const disabled = locked || expired || holding;
  const touch = useButtonTouch(disabled);

  return (
    <div className="reaction-action-bar" data-testid={TESTIDS.reactionBanner}>
      {pending ? (
        <span role="status">正在提交…</span>
      ) : error !== null ? (
        <span role="alert">{error}</span>
      ) : expired ? (
        <span role="status">应答已截止，等待房间结算…</span>
      ) : null}
      <div className="reaction-timing-row">
        <ReactionCountdown deadlineAt={deadlineAt} durationMs={durationMs} />
        <TargetActionButton
          {...touch}
          className="reaction-mute"
          data-testid={TESTIDS.reactionMute}
          disabled={disabled}
          onClick={onMute}
        >
          本回合不再询问
        </TargetActionButton>
      </div>
      <div className="match-card-action-buttons reaction-action-buttons">
        <TargetActionButton
          {...touch}
          data-testid={TESTIDS.reactionDecline}
          disabled={disabled}
          onClick={onDecline}
        >
          不出
        </TargetActionButton>
        <TargetActionButton
          {...touch}
          data-testid={TESTIDS.reactionConfirm}
          variant="commit"
          disabled={disabled || !confirmEnabled}
          onClick={onConfirm}
        >
          出牌
        </TargetActionButton>
      </div>
    </div>
  );
}
