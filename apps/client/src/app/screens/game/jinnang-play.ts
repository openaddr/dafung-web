import { useMemo, useState } from "react";
import type { Board } from "@dafung/core/engine/board";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import { shieldAfterFortification, shieldPointsOf } from "@dafung/core/engine/city-shield";
import { defenseAfterRecovery, defenseAfterSiege } from "@dafung/core/engine/defense";
import { recoveryAmount } from "@dafung/core/engine/trend-recovery";
import type { SeatBoard, SeatCity } from "@dafung/core/protocol/seat-queries";
import {
  JINNANG_ATTACK_LIMIT_PER_TURN,
  isReactionCard,
  jinnangCardOf,
  playedCardId,
} from "@dafung/core/engine/jinnang";
import { formatMoney } from "@dafung/core/engine/money";
import { activeSkillById } from "@dafung/core/engine/skills";
import type { SeatAction, SeatView } from "@app/store/gameStore";
import { jinnangCardAction } from "@dafung/core/protocol/seat-interaction";
import { jinnangPreview } from "./jinnang-targets";

export const JINNANG_WRONG_PHASE = "当前阶段不可使用";
const PRIMARY_ACTION = {
  selectTargets: { label: "选择目标", variant: "primary" },
  selectCards: { label: "选择锦囊", variant: "primary" },
  confirmTarget: { label: "确认出牌", variant: "commit" },
  playCard: { label: "出牌", variant: "commit" },
  useSkill: { label: "发动", variant: "commit" },
} as const;

export function heldCardAction(option: ChoiceOption) {
  return PRIMARY_ACTION[option.available ? jinnangCardAction(option.id) : "playCard"];
}

interface ReadingDraft {
  decisionPoint: string;
  cardId: string;
  handIndex: number;
}

export function jinnangUnavailableReason(option: ChoiceOption): string {
  if (isReactionCard(jinnangCardOf(option.id))) return "仅可在应答时打出";
  if (option.reason === undefined) throw new Error(`锦囊选项 ${option.id} 缺少不可用原因`);
  return option.reason;
}

/** 目标城匾下预览本次操作对该城的实际变化。 */
export function cityChangePreview(
  cardId: string,
  { owner, tile }: SeatCity,
  snapshot: Pick<
    SeatView["snapshot"],
    "round" | "cityDamageBonus" | "activeIndex" | "players" | "trend"
  >,
) {
  const { effect } = jinnangCardOf(cardId);
  if (
    effect.kind !== "cityDamage" &&
    effect.kind !== "cityDefenseRecovery" &&
    effect.kind !== "fortify"
  )
    return undefined;
  if (owner === null) throw new Error(`${cardId}目标城池 ${tile.name} 缺少城主`);
  const { defense, shield } = owner;
  if (effect.kind === "cityDamage") {
    // 有盾时保留防御＋护盾两项。这里只预估本击，不推演破城后的重建与归属。
    if (snapshot.cityDamageBonus === 0 || shield !== undefined) return undefined;
    return `${defense}→${defenseAfterSiege(owner, effect.damage, snapshot)}`;
  }
  if (effect.kind === "fortify") {
    const after = shieldAfterFortification(shield, effect.amount, snapshot.round);
    return `${shieldPointsOf(shield)}→${shieldPointsOf(after)}`;
  }
  const amount = recoveryAmount(effect.amount, snapshot.trend);
  return `${defense}→${defenseAfterRecovery(owner, amount)}`;
}

/** 将同一座位视图排成安卓动作条和手牌架，点按直接译为玩家意图。 */
export function useJinnangPlay(
  view: SeatView,
  board: Board,
  seatBoard: SeatBoard,
  visibleBoard: SeatBoard,
  act: SeatAction,
) {
  const [reading, setReading] = useState<ReadingDraft | null>(null);
  const { jinnang, interactive, decisionPoint, snapshot } = view;
  const preview = useMemo(() => jinnangPreview(view, board, seatBoard), [view, board, seatBoard]);
  if (jinnang === null) return null;
  const { options, selectedOption, targets, canConfirm, stratagem } = jinnang;
  const attacksLeft = JINNANG_ATTACK_LIMIT_PER_TURN - snapshot.attackJinnangPlayed;
  const attackStatus =
    jinnang.stage !== "exchange" && snapshot.attackJinnangPlayed > 0
      ? attacksLeft === 0
        ? "本回合「攻」次数已用完"
        : `本回合还可打 ${attacksLeft} 张「攻」`
      : undefined;
  const readingOption =
    reading !== null && reading.decisionPoint === decisionPoint && selectedOption === null
      ? options.find(
          (option) =>
            !option.available &&
            option.id === reading.cardId &&
            option.handIndex === reading.handIndex,
        )
      : undefined;
  const selected = selectedOption ?? readingOption ?? null;
  const pendingCard = jinnang.pendingJinnang;
  const exchange =
    jinnang.stage === "exchange" ? activeSkillById(jinnang.pendingSkill!.skillId) : null;
  const exchangeSelection =
    exchange === null
      ? undefined
      : new Set(jinnang.exchangeCards.map(({ handIndex }) => handIndex));
  // 制衡进入手牌架后，只有选城的技能仍在技能页完成草选。
  const skillCard =
    exchange !== null
      ? undefined
      : (jinnang.pendingSkill ??
        (selected !== null && isSkillOption(selected) ? { skillId: selected.skillId } : undefined));
  const canSelect = interactive && decisionPoint !== null && targets === null;
  const hasDraft = selected !== null || jinnang.stage !== "hand";
  const confirmAction = readingOption === undefined ? jinnang.confirmAction : "playCard";
  // 题头与取消并排，长名和范围仍在牌文首行完整呈现。
  const confirmation = preview.scope?.confirmation;
  const primaryAction =
    exchangeSelection !== undefined
      ? {
          ...PRIMARY_ACTION.useSkill,
          label: exchangeSelection.size === 0 ? "换牌" : `换${exchangeSelection.size}张`,
        }
      : confirmation?.kind === "single" && confirmation.action.length <= 4
        ? { ...PRIMARY_ACTION.confirmTarget, label: confirmation.action }
        : PRIMARY_ACTION[confirmAction];
  const cancel = () => {
    if (readingOption !== undefined) {
      setReading(null);
      return;
    }
    return act({ type: "cancel" });
  };
  const changePreview =
    pendingCard !== null && targets?.domain === "city" && targets.selected.length > 0
      ? cityChangePreview(
          playedCardId(pendingCard),
          seatBoard.cities[targets.selected[0]],
          snapshot,
        )
      : undefined;
  const onSelect = (option: ChoiceOption | null) => {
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
      decisionPoint,
      cardId: option.id,
      handIndex: option.handIndex,
    });
  };
  return {
    skillReady: canSelect && options.some((option) => isSkillOption(option) && option.available),
    hand: {
      options,
      stratagem,
      targeting: targets !== null,
      exchangeSelection,
      selected,
      asCardId: pendingCard === null ? selected?.asCardId : pendingCard.asCardId,
      selectedHandIndex: readingOption?.handIndex ?? jinnang.selectedHandIndex,
      canSelect,
      onSelect,
    },
    targetStep: targets,
    action: {
      ...preview,
      targeting: jinnang.stage !== "hand",
      skillCard,
      targetCard:
        pendingCard === null
          ? undefined
          : { cardId: pendingCard.cardId, handIndex: pendingCard.handIndex },
      cityChangePreview: changePreview,
      damageBonus: snapshot.cityDamageBonus,
      // 指下牌与草选牌共用说明。只重算当前指下牌的候选，实际命令始终取座位视图。
      readCard(held: ChoiceOption | undefined, selectedElsewhere: number) {
        if (exchange !== null && held === undefined)
          return {
            detail:
              selectedElsewhere > 0
                ? `${exchange.name} · 其他组已选 ${selectedElsewhere} 张`
                : `${exchange.name} · 请选择要弃置的锦囊`,
          };
        if (pendingCard !== null) {
          const readingCardId = playedCardId(pendingCard);
          return {
            readingCardId,
            handIndex: pendingCard.handIndex,
            // 选城失败由 useCityRange 跟随这次点按展示，中断后不重放。
            detail: targets?.domain === "seat" ? targets.unavailableReason : undefined,
            attackStatus: jinnangCardOf(readingCardId).tags.includes("攻")
              ? attackStatus
              : undefined,
            scope: preview.scope,
          };
        }
        const card = held === undefined ? selected : held;
        if (card === null) {
          if (
            attackStatus !== undefined &&
            (options.some((option) => option.cardTags?.includes("攻")) ||
              (stratagem !== null && jinnangCardOf(stratagem.asCardId).tags.includes("攻")))
          )
            return { attackStatus };
          return null;
        }
        if (isSkillOption(card)) return null;
        const { handIndex } = card;
        if (handIndex === undefined) throw new Error(`锦囊 ${card.id} 缺少手牌位置`);
        const name = {
          readingCardId: playedCardId(card),
          handIndex,
          stratagem:
            stratagem === null || held !== undefined
              ? undefined
              : {
                  cardId: stratagem.asCardId,
                  original: card.id,
                  active: card.asCardId !== undefined,
                  disabled: !canSelect || !stratagem.available,
                  reason: stratagem.reason,
                  toggle() {
                    if (card.asCardId !== undefined) {
                      onSelect(options.find((option) => option.handIndex === handIndex)!);
                      return;
                    }
                    setReading(null);
                    act({ type: "selectStratagem", handIndex });
                  },
                },
        };
        if (!card.available) return { ...name, detail: jinnangUnavailableReason(card) };
        const { levy } = card;
        const attack = jinnangCardOf(name.readingCardId).tags.includes("攻");
        // 按住时用权威城况校验候选并计数。落印前，城名与国号跟随沙盘揭晓。
        const scope =
          card === selected ? preview.scope : jinnangPreview(view, board, seatBoard, card).scope;
        return {
          ...name,
          attackStatus: attack ? attackStatus : undefined,
          detail:
            levy !== undefined
              ? `对其余 ${levy.affectedSeats.length} 位玩家各征至多 ${formatMoney(levy.maxPerSeat)}`
              : undefined,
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
      primaryAction: hasDraft ? primaryAction : null,
      cancelLabel: hasDraft ? "取消" : undefined,
      canConfirm,
      canCancel: readingOption === undefined ? jinnang.canCancel : canSelect,
      canPass: jinnang.canPass,
      onPlay: () => canConfirm && act({ type: "confirm" }).status === "submitted",
      onPass: () => act({ type: "pass" }),
      onCancel: cancel,
    },
  };
}
