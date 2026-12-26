// 组件收口:保留现实现(语义达标,动到时才评估收口)(细则 docs/design/组件收口.md)
// 在右栏播报中说明正在等待哪一席。交涉时按快照的 decisionOwner 显示城主。
import { useEffect, useState } from "react";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import { PHASE_CHOICES } from "@dafung/core/engine/choices";
import { BroadcastStatus } from "./BroadcastLine";
import { TESTIDS } from "./testids";

/** 超时安抚阈值(秒):同一句等待文案持续超过该秒数才追加已候计时。 */
const WAIT_ANNOUNCE_S = 8;

/** 推导等待文案。无须显示时返回 null。 */
function waitingText(
  { snapshot, interactive, seat: viewSeat }: SeatInteractionView<GameSnapshot>,
  selfPresenting: boolean,
  online: boolean,
): string | null {
  if (snapshot.phase !== "Playing") return null;
  if (snapshot.turnPhase === "AwaitingRoundSkillDraft") {
    const draft = snapshot.roundSkillDraft;
    const round = `第 ${snapshot.round} 轮`;
    if (draft === null) return `${round} · 等待他人选技`;
    if (draft.confirmedSkillId === null) return `${round} · 选择技能`;
    const chosen = draft.candidates.find((option) => option.id === draft.confirmedSkillId)!;
    return `${round} · 已选「${chosen.name}」· 等待他人`;
  }
  if (interactive) return null;
  if (snapshot.turnPhase === "Roll" || snapshot.pendingReaction?.view.kind === "march") return null;
  // 决策归属座位(单源:engine.decisionOwner 经快照透出——珍宝交涉=城主(可能 ≠ 访客),
  // 其余相位 = activeIndex;UI 不再复读推导,spec #107 C1)。
  const owner = snapshot.players[snapshot.decisionOwner];
  if (!owner) return null;
  if (owner.isBot) return null;
  if (online && snapshot.decisionOwner !== viewSeat) {
    const name = `「${owner.guohao}」`;
    // 决策相位显示具体等待对象，破产清算单列。
    if (snapshot.turnPhase === "AwaitingBankruptcySettle") return `${name}正在变卖家产`;
    if (Object.hasOwn(PHASE_CHOICES, snapshot.turnPhase)) return `${name}正在抉择`;
    return `静候${name}落子`;
  }
  return selfPresenting && snapshot.decisionOwner === viewSeat ? "处理中" : null;
}

export function WaitingBar({
  seatView,
  online,
}: {
  seatView: SeatInteractionView<GameSnapshot>;
  online: boolean;
}) {
  const selfPresenting = useGameStore((s) => s.selfPresenting);
  const text = waitingText(seatView, selfPresenting, online);
  // 已候秒数:按连续等待会话计时,text 变化(等待对象换了)即归零重计;条卸载即清表。
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!text) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [text]);
  if (!text) return null;
  return (
    <BroadcastStatus
      testId={TESTIDS.waitingBar}
      title={
        <span data-testid={TESTIDS.thinking}>
          {text}
          {elapsed > WAIT_ANNOUNCE_S && ` ${elapsed} 秒`}
          <span className="waiting-dots" aria-hidden />
        </span>
      }
    />
  );
}
