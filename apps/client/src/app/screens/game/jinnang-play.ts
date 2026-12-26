import { useMemo, useState } from "react";
import type { Board } from "@dafung/core/engine/board";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import { defenseAfterRecovery, shieldAfterFortification } from "@dafung/core/engine/defense";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import { isReactionCard, jinnangCardOf } from "@dafung/core/engine/jinnang";
import { formatMoney } from "@dafung/core/engine/money";
import type { GameSnapshot } from "@app/store/gameStore";
import {
  jinnangCardAction,
  type SeatInteractionView,
  type SeatIntent,
  type SeatIntentResult,
} from "@dafung/core/protocol/seat-interaction";
import { jinnangPreview } from "./jinnang-targets";

export const JINNANG_WRONG_PHASE = "当前阶段不可使用";
const PRIMARY_ACTION = {
  selectTargets: { label: "选择目标", variant: "primary" },
  confirmTarget: { label: "确定", variant: "commit" },
  playCard: { label: "出牌", variant: "commit" },
  useSkill: { label: "发动", variant: "commit" },
} as const;

export function heldCardAction(option: ChoiceOption) {
  return PRIMARY_ACTION[option.available ? jinnangCardAction(option.id) : "playCard"];
}

interface ReadingDraft {
  gameId: string;
  seat: number;
  decisionPoint: string;
  cardId: string;
  handIndex: number;
}

export function jinnangUnavailableReason(option: ChoiceOption): string {
  if (isReactionCard(jinnangCardOf(option.id))) return "仅可在响应窗打出";
  if (option.reason === undefined) throw new Error(`锦囊选项 ${option.id} 缺少不可用原因`);
  return option.reason;
}

/** 牌文保留基础量，选城后另列这一城的预计变化。 */
export function cityRecoveryPreview(cardId: string, { owner, tile }: SeatCity, round: number) {
  const { effect } = jinnangCardOf(cardId);
  if (effect.kind !== "cityDefenseRecovery" && effect.kind !== "fortify") return undefined;
  if (owner === null) throw new Error(`${cardId}目标城池 ${tile.name} 缺少城主`);
  const { defense, shield } = owner;
  const points = shield === undefined ? 0 : shield.points;
  if (effect.kind === "fortify") {
    const after = shieldAfterFortification(shield, effect.amount, round);
    return `护盾 ${points}→${after.points} · 防御 ${defense} 不变\n第${after.expiresRound}轮${owner.guohao}席到期`;
  }
  const after = defenseAfterRecovery(owner, effect.amount);
  return `预计实补 ${after - defense} · 防 ${defense}→${after}/${owner.fullDefense}\n盾 ${points} 不变`;
}

/** 将同一座位视图排成安卓动作条和手牌架，点按直接译为玩家意图。 */
export function useJinnangPlay(
  view: SeatInteractionView<GameSnapshot>,
  board: Board,
  seatBoard: SeatBoard,
  visibleBoard: SeatBoard,
  act: (intent: SeatIntent) => SeatIntentResult,
) {
  const [reading, setReading] = useState<ReadingDraft | null>(null);
  const { jinnang, interactive, seat, decisionPoint, snapshot } = view;
  const preview = useMemo(() => jinnangPreview(view, board, seatBoard), [view, board, seatBoard]);
  if (jinnang === null) return null;
  const { options, selectedOption, targets, canConfirm } = jinnang;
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
  const skillCard =
    jinnang.pendingSkill ??
    (selected !== null && isSkillOption(selected) ? { skillId: selected.skillId } : undefined);
  const canSelect = interactive && decisionPoint !== null && targets === null;
  const hasDraft = selected !== null || targets !== null;
  const confirmAction = readingOption === undefined ? jinnang.confirmAction : "playCard";
  const cancel = () => {
    if (readingOption !== undefined) {
      setReading(null);
      return;
    }
    return act({ type: "cancel" });
  };
  let detail = skillCard === undefined ? undefined : preview.scope?.summary;
  if (targets !== null) {
    const facts: string[] = detail === undefined ? [] : [detail];
    if (pendingCard !== null && targets.domain === "city" && targets.selected.length > 0) {
      const city = seatBoard.cities[targets.selected[0]];
      const change = cityRecoveryPreview(pendingCard.cardId, city, snapshot.round);
      if (change !== undefined) facts.push(change);
    }
    const fire = preview.fireWallPreview;
    if (fire !== undefined) {
      const { owner } = seatBoard.cities[fire.sourceTileIndex];
      const name = targets.selectedLabels[0];
      const target =
        owner === null
          ? name
          : `${owner.guohao} ${name}${fire.affected.has(fire.sourceTileIndex) ? "" : "（本城免伤）"}`;
      facts.push(`目标 · ${target}`);
    } else if (preview.scope === undefined) {
      facts.push(...targets.selectedLabels);
      if (targets.selected.length < targets.min) facts.push("请选择目标");
    }
    if (targets.unavailableReason !== undefined) facts.push(targets.unavailableReason);
    if (facts.length > 0) detail = facts.join(" · ");
  }
  return {
    clearReading: () => setReading(null),
    skillReady: canSelect && options.some((option) => isSkillOption(option) && option.available),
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
    action: {
      ...preview,
      targeting: targets !== null,
      skillCard,
      targetCard:
        pendingCard === null
          ? undefined
          : { cardId: pendingCard.cardId, handIndex: pendingCard.handIndex },
      detail,
      // 指下牌与草选牌共用说明。只重算当前指下牌的候选，实际命令始终取座位视图。
      readCard(held: ChoiceOption | undefined) {
        const card = held === undefined ? selected : held;
        if (card === null || isSkillOption(card)) return null;
        const name = { readingCardId: card.id, handIndex: card.handIndex };
        if (!card.available) return { ...name, detail: jinnangUnavailableReason(card) };
        const { levy } = card;
        // 按住时用权威城况校验候选并计数。落印前，城名与国号跟随沙盘揭晓。
        const scope =
          card === selected ? preview.scope : jinnangPreview(view, board, seatBoard, card).scope;
        return {
          ...name,
          detail:
            levy === undefined
              ? undefined
              : `对其余 ${levy.affectedSeats.length} 位玩家各征至多 ${formatMoney(levy.maxPerSeat)}`,
          scope:
            scope && seatBoard !== visibleBoard
              ? {
                  ...scope,
                  objects: scope.objects.filter(
                    ({ id, city }) => city === undefined || visibleBoard.cities[id].owner !== null,
                  ),
                }
              : scope,
        };
      },
      primaryAction: hasDraft ? PRIMARY_ACTION[confirmAction] : null,
      cancelLabel: hasDraft ? "取消" : undefined,
      canConfirm,
      canCancel: readingOption === undefined ? jinnang.canCancel : canSelect,
      canPass: jinnang.canPass,
      onPlay: () => {
        if (canConfirm) act({ type: "confirm" });
      },
      onPass: () => act({ type: "pass" }),
      onCancel: cancel,
    },
  };
}
