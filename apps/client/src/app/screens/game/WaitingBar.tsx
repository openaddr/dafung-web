// 组件收口:保留现实现(语义达标,动到时才评估收口)(细则 docs/design/组件收口.md)
// G-3/16/21 统一等待状态条:本地玩家非交互时,按「谁在拖节奏」给出过程反馈。
//   - 联机等远端人类操作 →「静候『魏』落子…」
//   - 决策类相位(Awaiting* 系)轮到非本地玩家 →「『魏』正在抉择…」;
//     破产清算相位 →「『魏』正在变卖家产…」(G-21 债权人可见对方变卖抵债)
// X7 #26:同一等待超过 8 秒追加「(已候 N 秒)」——静态省略号在联机长等待下等于没反馈。
// X8 #27 交接:文案主体按决策归属座位取——快照直排 decisionOwner(engine.decisionOwner
// 的透出:珍宝交涉=城主,其余=activeIndex;spec #107 C1 单源化,UI 不再手抄推导)——
// 访客关闭交涉卷轴后等待条接管「等待城主抉择」的反馈。
// 远端等待在右栏显示。
import { useEffect, useState } from "react";
import type { GameSnapshot } from "@app/store/gameStore";
import type { TurnPhase } from "@dafung/core/engine/authority";
import { PHASE_CHOICES } from "@dafung/core/engine/choices";
import { BroadcastStatus } from "./BroadcastLine";
import { TESTIDS } from "./testids";

export interface WaitingBarProps {
  /** 当前对局快照(读 phase/turnPhase/decisionOwner/players)。 */
  snapshot: GameSnapshot;
  /** 此刻本地玩家能否操作(false = 本地在等别人)。 */
  interactive: boolean;
  /** 本席提交的动作在途。行军由右栏提示。 */
  selfPresenting: boolean;
  /** 本地视角座位(联机=自己分到的座位;单机=当前活跃人类座位)。 */
  viewSeat: number;
  /** 是否联机对局(单机时除本地外只有 bot,不出现「静候远端人类」分支)。 */
  online: boolean;
}

/** 决策类相位:轮到该玩家做选择(掷骰 Roll 不在其中——那是「落子」不是「抉择」)。
 *  单源(spec #107 C1):键集直接取 ADR-0013 选项集注册表——PHASE_CHOICES 注册了
 *  哪些相位,哪些就是决策相位;不再手抄第三份相位清单防漂移。 */
const DECISION_PHASES: ReadonlySet<TurnPhase> = new Set(Object.keys(PHASE_CHOICES) as TurnPhase[]);

/** 超时安抚阈值(秒):同一句等待文案持续超过该秒数才追加已候计时。 */
const WAIT_ANNOUNCE_S = 8;

/** 推导等待文案。无须显示时返回 null。 */
function waitingText(
  snapshot: GameSnapshot,
  interactive: boolean,
  selfPresenting: boolean,
  viewSeat: number,
  online: boolean,
): string | null {
  if (snapshot.phase !== "Playing") return null;
  if (snapshot.turnPhase === "AwaitingRoundSkillDraft") {
    const draft = snapshot.roundSkillDraft;
    const round = `第 ${snapshot.round} 轮`;
    if (draft === null) return `${round} · 等待其他玩家选择技能…`;
    if (draft.confirmedSkillId === null) return `${round} · 选择技能`;
    const chosen = draft.candidates.find((option) => option.id === draft.confirmedSkillId)!;
    return `${round} · 已确认「${chosen.name}」，等待其他玩家选择技能…`;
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
    if (snapshot.turnPhase === "AwaitingBankruptcySettle") return `${name}正在变卖家产…`;
    if (DECISION_PHASES.has(snapshot.turnPhase)) return `${name}正在抉择…`;
    return `静候${name}落子…`;
  }
  return selfPresenting && snapshot.decisionOwner === viewSeat ? "处理中…" : null;
}

export function WaitingBar({
  snapshot,
  interactive,
  selfPresenting,
  viewSeat,
  online,
}: WaitingBarProps) {
  const text = waitingText(snapshot, interactive, selfPresenting, viewSeat, online);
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
          {elapsed > WAIT_ANNOUNCE_S && `(已候 ${elapsed} 秒)`}
          <span className="waiting-dots" aria-hidden />
        </span>
      }
    />
  );
}
