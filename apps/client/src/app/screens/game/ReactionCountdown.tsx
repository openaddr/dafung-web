import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Button } from "@base-ui/react/button";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { TESTIDS } from "./testids";

interface ReactionTiming {
  deadlineAt: number;
  durationMs: number;
}

export function useReactionExpired(deadlineAt: number | null) {
  const [expiredDeadline, setExpiredDeadline] = useState<number | null>(null);
  useEffect(() => {
    if (deadlineAt === null) return;
    const delay = deadlineAt - performance.now();
    const expire = () => setExpiredDeadline(deadlineAt);
    if (delay <= 0) {
      expire();
      return;
    }
    const onVisibility = () => {
      if (deadlineAt <= performance.now()) expire();
    };
    const timeout = setTimeout(expire, Math.ceil(delay));
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [deadlineAt]);
  return deadlineAt !== null && (expiredDeadline === deadlineAt || deadlineAt <= performance.now());
}

export function ReactionCountdown({
  deadlineAt,
  durationMs,
  id,
}: ReactionTiming & { id?: string }) {
  // 计时器只负责唤醒。长帧或同窗校准后，直接按原截止读数。
  const remaining = Math.max(0, deadlineAt - performance.now());
  const seconds = Math.ceil(remaining / 1000);
  const [, setSeconds] = useState(seconds);
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const beat = () => {
      clearTimeout(timeout);
      const left = Math.max(0, deadlineAt - performance.now());
      const next = Math.ceil(left / 1000);
      setSeconds(next);
      if (next > 0) timeout = setTimeout(beat, Math.max(1, left - (next - 1) * 1000));
    };
    beat();
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [deadlineAt]);

  return (
    <span
      id={id}
      className="reaction-countdown"
      data-urgent={seconds <= 5 || undefined}
      style={{ "--reaction-left": Math.min(1, remaining / durationMs) } as CSSProperties}
    >
      <span className="reaction-countdown-track" aria-hidden="true" />
      <span className="reaction-countdown-time">
        <span data-testid={TESTIDS.reactionTimer}>{seconds}</span> 秒
      </span>
    </span>
  );
}

export function ReactionEntry({
  scope,
  announcedScope,
  actor,
  subject,
  deadlineAt,
  durationMs,
  expired,
  locked,
  onPress,
}: ReactionTiming & {
  scope: string;
  announcedScope: RefObject<string | null>;
  actor: string;
  subject: string;
  expired: boolean;
  locked: boolean;
  onPress: (origin: Element | null) => void;
}) {
  const summary = useId();
  const countdown = useId();
  const touch = useButtonTouch(locked ? null : scope);
  const origin = useRef<Element | null>(null);
  // 查阅时焦点留在原处。先挂空的读屏区，再逐问更新，不把倒计时放进公告。
  const [notice, setNotice] = useState<{ scope: string; order: number } | null>(null);
  useEffect(() => {
    if (locked || announcedScope.current === scope) return;
    // 入口可能先从右栏移到新打开的弹窗，公告实际交给读屏后才记作已读。
    if (notice?.scope === scope) announcedScope.current = scope;
    else setNotice({ scope, order: notice === null ? 1 : notice.order + 1 });
  }, [scope, locked, notice, announcedScope]);
  return (
    <>
      <span
        className="sr-only"
        role="status"
        aria-live={locked ? "off" : "assertive"}
        aria-atomic="true"
      >
        {!locked && notice?.scope === scope && `第 ${notice.order} 次询问，${actor} ${subject}`}
      </span>
      <Button
        {...touch}
        type="button"
        className="reaction-entry"
        data-testid={TESTIDS.reactionEntry}
        aria-label={expired ? "应答已截止" : "进入应答"}
        aria-describedby={`${summary} ${countdown}`}
        disabled={locked}
        onFocus={({ relatedTarget }) => {
          origin.current = relatedTarget;
        }}
        onClick={({ currentTarget }) =>
          onPress(
            document.activeElement === currentTarget ? origin.current : document.activeElement,
          )
        }
      >
        <span className="reaction-entry-action">{expired ? "已截止" : "进入应答"}</span>
        <ReactionCountdown id={countdown} deadlineAt={deadlineAt} durationMs={durationMs} />
        <span id={summary} className="reaction-entry-subject">
          {actor} {subject}
        </span>
      </Button>
    </>
  );
}
