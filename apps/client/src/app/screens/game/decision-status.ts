import type { GameController } from "@app/controllers/controller";
import type { SeatView } from "@app/store/gameStore";
import type { PendingLandKind } from "@dafung/core/engine/movement-flow";
import type { SeatRoles } from "./seat-roles";

export type DecisionReceipt = ReturnType<GameController["decisionReceiptAt"]>;

export function submissionText(receipt: NonNullable<DecisionReceipt>) {
  return receipt === "accepted" ? "已受理，等待结算" : "正在提交…";
}

export function landingTitle(kind: PendingLandKind) {
  return kind === "PropertyAvailable" ? "购置城池" : "城防升级";
}

export interface NextStep {
  label: string | null;
  detail?: string;
  announcement: string | null;
}

/** 轮到本席时保留实际动作。旁观只读公开决策签，不能由响应目标推断谁有牌。 */
export function nextStep(
  { snapshot, seat, reaction, roundSkillDraft, jinnang, interactive, autopilotOn }: SeatView,
  { actingSeat, actor, choosingSkills, rolling }: SeatRoles,
  {
    receipt,
    parked,
    handReady,
    skillReady,
  }: { receipt: DecisionReceipt; parked: boolean; handReady: boolean; skillReady: boolean },
): NextStep | null {
  if (snapshot.phase !== "Playing") return null;
  if (receipt !== null) {
    const text = submissionText(receipt);
    return { label: text, announcement: text };
  }
  if (choosingSkills) {
    const round = `第 ${snapshot.round} 轮`;
    if (roundSkillDraft === null)
      return { label: "等待选择技能", announcement: `${round}，等待其他席选择技能` };
    const { candidates, confirmedSkillId } = roundSkillDraft;
    if (confirmedSkillId !== null) {
      const chosen = candidates.find((option) => option.id === confirmedSkillId)!;
      return {
        label: `已选${chosen.name}`,
        detail: "等待其他席",
        announcement: `${round}，已选${chosen.name}，等待其他席`,
      };
    }
    const label = autopilotOn ? "托管选择技能" : "选择技能";
    return { label, detail: round, announcement: `${round}，${label}` };
  }
  if (reaction !== null) {
    if (reaction.answered) return { label: "已答，等待结算", announcement: "已答，等待结算" };
    // 本席读应答公告，其他席读公开牌序或暂驻城，题头不重复公告。
    if (reaction.asked && autopilotOn) return { label: "托管应答", announcement: null };
    if (reaction.asked && !reaction.muted) return null;
    const label = reaction.kind === "march" ? "等待拦检" : "等待应答";
    return { label, announcement: null };
  }
  if (rolling) return { label: "自动掷骰", announcement: "自动掷骰" };
  // 决策签会随演出进度隐藏尚未揭晓的领奖席、交易城主和下一回合的决定。
  if (actor === null) return null;
  if (actingSeat === seat) {
    if (autopilotOn) return { label: "托管中", announcement: "本席托管中" };
    if (jinnang !== null && interactive) {
      const actions = [
        handReady && "可出牌",
        skillReady && "可发动技能",
        jinnang.canPass && "可结束出牌",
      ];
      const announcement =
        jinnang.stage === "target"
          ? jinnang.canConfirm
            ? "可确认目标"
            : "请选择目标"
          : jinnang.stage === "exchange"
            ? jinnang.canConfirm
              ? "可确认换牌"
              : "请选择要换的锦囊"
            : actions.filter(Boolean).join("，");
      return { label: null, announcement };
    }
    if (!parked) return null;
  }
  // 已暂收的抉择在原操作位保留题名。交易和托管债务由行军到达时读出。
  const choosing = (label: string) => ({ label, announcement: `${actor.guohao}，${label}` });
  switch (snapshot.turnPhase) {
    case "AwaitingJinnang":
      return choosing("出牌阶段");
    case "AwaitingDecision":
      return choosing(landingTitle(snapshot.pendingLand!.kind));
    case "AwaitingSkillSwap":
      return choosing("替换技能");
    case "AwaitingTreasureOwner":
      return { label: parked ? "珍宝交易" : "等待报价", announcement: null };
    case "AwaitingBankruptcySettle":
      return snapshot.treasureVisitor === null
        ? choosing("破产清算")
        : { label: "待清偿", announcement: null };
    case "AwaitingContestPrize":
      return choosing("选择奖励");
    default:
      return null;
  }
}
