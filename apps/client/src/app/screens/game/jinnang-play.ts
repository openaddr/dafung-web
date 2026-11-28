import { useState } from "react";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import { isReactionCard, jinnangCardOf } from "@dafung/core/engine/jinnang";
import { formatMoney } from "@dafung/core/engine/money";
import type { GameSnapshot } from "@app/store/gameStore";
import type {
  SeatInteractionView,
  SeatIntent,
  SeatIntentResult,
} from "@dafung/core/protocol/seat-interaction";

export const JINNANG_WRONG_PHASE = "当前阶段不可使用";
const PRIMARY_ACTION = {
  selectTargets: { label: "选目标", variant: "primary" },
  nextTarget: { label: "下一步", variant: "primary" },
  confirmTarget: { label: "确定", variant: "commit" },
  playCard: { label: "出牌", variant: "commit" },
  useSkill: { label: "发动", variant: "commit" },
} as const;

interface ReadingDraft {
  gameId: string;
  seat: number;
  decisionPoint: string;
  cardId: string;
  handIndex: number;
}

export function jinnangUnavailableReason(option: ChoiceOption): string {
  if (isReactionCard(jinnangCardOf(option.id))) return JINNANG_WRONG_PHASE;
  if (option.reason === undefined) throw new Error(`锦囊选项 ${option.id} 缺少不可用原因`);
  return option.reason;
}

/** 将同一座位视图排成安卓动作条和手牌架，点按直接译为玩家意图。 */
export function useJinnangPlay(
  view: SeatInteractionView<GameSnapshot>,
  act: (intent: SeatIntent) => SeatIntentResult,
) {
  const [reading, setReading] = useState<ReadingDraft | null>(null);
  const { jinnang, interactive, seat, decisionPoint, snapshot } = view;
  if (jinnang === null) return null;
  const { options, selectedOption, targets, stage, canConfirm } = jinnang;
  const readingOption =
    reading !== null &&
    reading.gameId === snapshot.gameId &&
    reading.seat === seat &&
    reading.decisionPoint === decisionPoint &&
    selectedOption === null
      ? options.find(
          (option) =>
            !option.available &&
            option.id === reading.cardId &&
            option.handIndex === reading.handIndex,
        )
      : undefined;
  const selected = selectedOption ?? readingOption ?? null;
  const pendingCard = jinnang.pendingJinnang;
  const selectedTile = targets?.domain === "city" ? targets.selected[0] : undefined;
  const fireWallPreview =
    pendingCard !== null &&
    selectedTile !== undefined &&
    jinnangCardOf(pendingCard.cardId).effect.kind === "fireWall"
      ? { sourceTileIndex: selectedTile, casterSeat: seat }
      : undefined;
  const skillCard =
    jinnang.pendingSkill ??
    (selected !== null && isSkillOption(selected)
      ? { heroId: selected.skillHeroId, skillId: selected.skillId }
      : undefined);
  const canSelect = interactive && decisionPoint !== null && targets === null;
  const hasDraft = selected !== null || targets !== null;
  const readingCardId = selected !== null && !isSkillOption(selected) ? selected.id : undefined;
  const confirmAction =
    pendingCard !== null && stage !== "two-a"
      ? "confirmTarget"
      : readingCardId === undefined
        ? jinnang.confirmAction
        : "playCard";
  const cancel = () => {
    if (readingOption !== undefined) setReading(null);
    else act({ type: "cancel" });
  };
  const detail =
    readingOption !== undefined
      ? jinnangUnavailableReason(readingOption)
      : targets !== null
        ? [
            targets.selected.length === 0 ? "请选择目标" : null,
            ...targets.selectedLabels.map((label, index) =>
              stage === "two-a" || stage === "two-b"
                ? `第${index === 0 ? "一" : "二"}位 ${label}`
                : label,
            ),
            targets.unavailableReason,
          ]
            .filter(Boolean)
            .join(" · ")
        : selected?.levy !== undefined
          ? `对其余 ${selected.levy.affectedSeats.length} 位诸侯各征至多 ${formatMoney(selected.levy.maxPerSeat)}`
          : undefined;
  return {
    clearReading: () => setReading(null),
    heroReady: canSelect && options.some((option) => isSkillOption(option) && option.available),
    hand: {
      options,
      targeting: targets !== null,
      selected,
      selectedHandIndex: readingOption?.handIndex ?? jinnang.selectedHandIndex,
      canSelect,
      onSelect(option: ChoiceOption | null) {
        if (!canSelect) return;
        if (option === null) {
          cancel();
          return;
        }
        if (isSkillOption(option)) {
          if (!option.available) return;
          setReading(null);
          act({ type: "selectSkill", optionId: option.id });
          return;
        }
        if (option.handIndex === undefined) throw new Error(`锦囊选项 ${option.id} 缺少手牌位置`);
        if (option.available) {
          setReading(null);
          act({ type: "selectCard", handIndex: option.handIndex });
          return;
        }
        if (selectedOption !== null && act({ type: "cancel" }).status !== "draft") return;
        setReading({
          gameId: snapshot.gameId,
          seat,
          decisionPoint,
          cardId: option.id,
          handIndex: option.handIndex,
        });
      },
    },
    targetStep: targets,
    fireWallPreview,
    action: {
      targeting: targets !== null,
      skillCard,
      targetCard:
        pendingCard === null
          ? undefined
          : { cardId: pendingCard.cardId, handIndex: pendingCard.handIndex },
      detail,
      readingCardId,
      primaryAction: hasDraft ? PRIMARY_ACTION[confirmAction] : null,
      cancelLabel: hasDraft ? "取消" : undefined,
      canConfirm,
      canCancel: readingOption === undefined ? jinnang.canCancel : canSelect,
      canBack: jinnang.canBack,
      canPass: jinnang.canPass,
      onPlay: () => {
        if (canConfirm) act({ type: "confirm" });
      },
      onPass: () => act({ type: "pass" }),
      onCancel: cancel,
      onBack: stage === "two-b" ? () => act({ type: "back" }) : undefined,
    },
  };
}
