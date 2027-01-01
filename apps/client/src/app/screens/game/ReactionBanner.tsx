import { useEffect, useId, useLayoutEffect, useRef, type RefObject } from "react";
import { useStore } from "zustand";
import { Button } from "@base-ui/react/button";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { getAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { previousCard } from "@app/fx/public-cards";
import type { PublicActionGroup } from "@app/fx/public-actions";
import type { StrikePlayback } from "@app/fx/city-strike";
import { cardMotionMs } from "@app/fx/timings";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { Motion } from "@dafung/core/engine/theme";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { ReactionCountdown } from "./ReactionCountdown";
import type { ManualAnswer, ReactionButton } from "./reaction-play";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";
import type { RackPreviewStore } from "./use-hand-rack-gesture";
import type { DecisionReceipt } from "./decision-status";
import { SubmissionStatus } from "./MatchHeading";

interface ReactionBannerProps {
  preview: RackPreviewStore;
  deadlineAt: number;
  durationMs: number;
  expired: boolean;
  closed?: boolean;
  confirmEnabled: boolean;
  locked: boolean;
  submission: DecisionReceipt;
  error: string | null;
  onConfirm: () => void;
  onDecline: () => void;
  onMute: () => void;
  isRepeat: (button: ReactionButton, at: number) => boolean;
}

const REACTION_REMINDER_LEAD_MS = 3000;
const CONTINUOUS_ANSWER_MS = 2000;

/** 跟本座的实际问询计时。作用域保留到权威换窗，重连和暂锁时撤掉在途提醒。 */
export function useReactionReminder(
  scope: string | null,
  answerDeadlineAt: number | null,
  {
    lastAnswer,
    series,
    watching,
  }: {
    lastAnswer: ManualAnswer | null;
    series: string | null;
    watching: boolean;
  },
): void {
  const interrupted = useRef<ManualAnswer | null>(null);
  const current = useRef<{
    scope: string;
    opened: boolean;
    armed: boolean;
    warned: boolean;
  } | null>(null);

  useEffect(() => {
    const audio = getAudio();
    if (!watching || document.visibilityState === "hidden") interrupted.current = lastAnswer;
    if (scope !== (current.current?.scope ?? null)) {
      // 本席问询可先于排队中的公开牌面出现。
      if (scope !== null) useFxStore.getState().cancelCardSounds();
      audio.stop("reaction", "fade");
      current.current =
        scope === null ? null : { scope, opened: false, armed: false, warned: false };
    }
    const reminder = current.current;
    // 权威已收窗但回执还没到时，右栏仍在等候，也要记住期间是否切过后台。
    if (reminder === null && !watching) return;
    let timeout: ReturnType<typeof setTimeout>;
    const update = () => {
      if (reminder === null) return;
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
        const consecutive =
          series !== null &&
          lastAnswer !== null &&
          lastAnswer !== interrupted.current &&
          lastAnswer.scope !== scope &&
          lastAnswer.series === series &&
          performance.now() - lastAnswer.at <= CONTINUOUS_ANSWER_MS;
        // 上次应答只影响紧随的一问。超时或换类后，不沿用更早的手动选择。
        interrupted.current = lastAnswer;
        if (!consecutive) audio.play("reactionOpen");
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
      interrupted.current = lastAnswer;
      if (reminder !== null) reminder.armed = false;
      update();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    update();
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearTimeout(timeout);
    };
  }, [scope, answerDeadlineAt, lastAnswer, series, watching]);
}

/** 新窗已接管亮牌。只摘同回合紧邻的上一件行动，沿用播报里实际打出的识破和终判。 */
export function previousCounterReceipt(
  groups: readonly PublicActionGroup[],
  turn: number,
  board: SeatBoard,
  playback: StrikePlayback,
  progressSeq?: number,
) {
  const prior = previousCard(groups, turn, playback, progressSeq);
  if (!prior?.chain?.verdict) return null;
  const { chain, seq, receipts, targetNames } = prior;
  const result = receipts.find((row) => row.kind === "notice" && row.seq === seq);
  if (result?.kind !== "notice") throw new Error("识破结算缺少原计判词");
  const order = chain.links.map(({ card }) => board.seats[card.seat].guohao);
  const damage = receipts.flatMap((row) =>
    row.kind === "city" && row.damageLoss
      ? [`${board.cities[row.tileIndex].tile.name} ${row.damageLoss}`]
      : [],
  );
  return (
    <div className="counter-receipt" role="group" aria-label="上次识破结果">
      <div>{result.text}</div>
      {damage.length
        ? damage.join("、")
        : [targetNames, result.prevented].filter(Boolean).join(" · ")}
      {order.length > 1 && <div>识破顺序 {order.join("→")}</div>}
    </div>
  );
}

export function ReactionAnnouncement({
  titleRef,
  seq,
  order,
  text,
  range,
  pending,
  onMinimize,
}: {
  titleRef: RefObject<HTMLHeadingElement | null>;
  seq: number;
  order: number;
  text: string;
  range: string;
  pending: boolean;
  onMinimize: () => void;
}) {
  const touch = useButtonTouch(pending ? null : order);
  const rangeId = useId();
  const request = useRef<HTMLDivElement>(null);
  const incoming = useFxStore((s) => s.incomingReactionSeq === seq);
  useLayoutEffect(() => {
    if (!incoming || useFxStore.getState().incomingReactionSeq !== seq) return;
    // 播放器逐窗交付。只点亮这一拍已经挂载的来牌，横竖屏切换后不再重播。
    useFxStore.setState({ incomingReactionSeq: null });
    if (order === 1 || document.hidden) return;
    const layout = request.current!.closest(".game-layout")!;
    for (const node of layout.querySelectorAll(
      '.reaction-request-title, .public-card-table[data-stage="waiting"] .public-card-face:last-child .match-card-frame, .treasure-exploration[data-outcome="waiting"] .match-treasure-card',
    ))
      node.animate(
        [
          {
            offset: 0,
            boxShadow: "0 0 0 2px var(--color-gold-bright), 0 0 12px var(--color-gold)",
          },
        ],
        { duration: cardMotionMs(), easing: Motion.ease.out },
      );
  }, [incoming, order, seq]);
  useLayoutEffect(() => {
    request.current!.scrollTop = 0;
  }, [order]);
  const [first, ...details] = range.split("\n");
  return (
    <div
      ref={request}
      className="reaction-request"
      data-next={order === 1 ? undefined : order % 2 === 0 ? "even" : "odd"}
    >
      {/* 每次换问都聚焦新题头，一次读完来牌和范围。读秒与草选不触发公告。 */}
      <div data-testid={TESTIDS.reactionText}>
        <h2
          ref={titleRef}
          key={order}
          className="reaction-request-title"
          tabIndex={-1}
          aria-describedby={rangeId}
        >
          {order > 1 && <span className="sr-only">第 {order} 次询问，</span>}
          {text}
        </h2>
        <div className="reaction-range" id={rangeId}>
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
        aria-label="收起应答窗口"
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
  closed,
  confirmEnabled,
  locked,
  submission,
  error,
  onConfirm,
  onDecline,
  onMute,
  isRepeat,
}: ReactionBannerProps) {
  const holding = useStore(preview, ({ card }) => card !== null);
  const disabled = locked || expired || closed === true || holding;
  const touch = useButtonTouch(disabled);
  // 触屏按起按时刻判断，避免保护期内按住、期外松手误答。读屏直接激活时在提交口判断。
  const press = (button: ReactionButton) => ({
    ...touch,
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      if (!isRepeat(button, event.nativeEvent.timeStamp)) touch.onPointerDown(event);
    },
  });

  return (
    <div className="reaction-action-bar" data-testid={TESTIDS.reactionBanner}>
      {submission !== null ? (
        <span role="status">
          <SubmissionStatus receipt={submission} />
        </span>
      ) : error !== null ? (
        <span role="alert">{error}</span>
      ) : expired || closed ? (
        <span role="status">
          已截止<span className="sr-only">，等待房间结算</span>
        </span>
      ) : null}
      <div className="reaction-timing-row">
        {submission === "accepted" || closed ? (
          <span />
        ) : (
          <ReactionCountdown deadlineAt={deadlineAt} durationMs={durationMs} />
        )}
        <TargetActionButton
          {...press("muteReactions")}
          className="reaction-mute"
          data-testid={TESTIDS.reactionMute}
          disabled={disabled}
          onClick={onMute}
        >
          本回合不再询问
        </TargetActionButton>
      </div>
      <div className="match-card-action-buttons match-decision-actions reaction-action-buttons">
        <TargetActionButton
          {...press("pass")}
          data-testid={TESTIDS.reactionDecline}
          disabled={disabled}
          onClick={onDecline}
        >
          不出
        </TargetActionButton>
        <TargetActionButton
          {...press("confirm")}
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
