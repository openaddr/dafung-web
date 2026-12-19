import { useEffect, useRef } from "react";
import { Button } from "@base-ui/react/button";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { getAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { ReactionCountdown } from "./ReactionCountdown";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";
import "./reaction-banner.css";

interface ReactionBannerProps {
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
  return (
    <div className="reaction-request">
      <div data-testid={TESTIDS.reactionText} role="status">
        <h2 className="reaction-request-title" tabIndex={-1}>
          {text}
        </h2>
        <div className="reaction-range">{range}</div>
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
  const disabled = locked || expired;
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
