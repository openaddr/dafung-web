// 组件收口：倒计时入口复用 Base UI Button。
import { useEffect, useId, useLayoutEffect, useState, type CSSProperties } from "react";
import { Button } from "@base-ui/react/button";
import { TESTIDS } from "./testids";
import "./reaction-countdown.css";

export function ReactionCountdown({
  round,
  deadlineAt,
  durationMs,
  description,
  opened,
  locked,
  onLockChange,
  onPress,
}: {
  round: number;
  deadlineAt: number;
  durationMs: number;
  description: string;
  opened: boolean;
  locked: boolean;
  onLockChange?: (locked: boolean) => void;
  onPress: () => void;
}) {
  const caption = useId();
  const [seconds, setSeconds] = useState(() =>
    Math.ceil(Math.max(0, deadlineAt - performance.now()) / 1000),
  );
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const beat = () => {
      const left = Math.max(0, deadlineAt - performance.now());
      const next = Math.ceil(left / 1000);
      setSeconds(next);
      if (next > 0) timeout = setTimeout(beat, Math.max(1, left - (next - 1) * 1000));
    };
    beat();
    return () => clearTimeout(timeout);
  }, [deadlineAt]);

  const unavailable = locked || seconds === 0;
  useLayoutEffect(() => onLockChange?.(unavailable), [onLockChange, unavailable]);

  return (
    <>
      <Button
        type="button"
        className="reaction-countdown"
        data-testid={TESTIDS.reactionEntry}
        aria-label={opened ? "返回查阅" : "打开反应窗"}
        aria-describedby={caption}
        aria-expanded={opened}
        disabled={!opened && unavailable}
        data-urgent={seconds <= 5 || undefined}
        style={{ "--reaction-left": Math.min(1, (seconds * 1000) / durationMs) } as CSSProperties}
        onClick={onPress}
      >
        <span className="reaction-countdown-round">第 {round} 轮</span>
        <span className="reaction-countdown-time">
          <span data-testid={TESTIDS.reactionTimer}>{seconds}</span> 秒
        </span>
      </Button>
      <span id={caption} className="sr-only">
        {description}，剩余 {seconds} 秒
      </span>
    </>
  );
}
