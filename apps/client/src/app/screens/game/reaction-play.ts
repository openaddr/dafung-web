import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { GameController } from "@app/controllers/controller";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type {
  JinnangReactionView,
  PindianReactionView,
  ReactionView,
} from "@dafung/core/engine/reaction-window";
import {
  reactionScopeOf,
  useGameStore,
  type SeatAction,
  type SeatView,
} from "@app/store/gameStore";
import { getAudio } from "@app/fx/audio";
import { announcedCards, counterLinks } from "@app/fx/counter-chain";
import { useFxStore } from "@app/fx/fxStore";
import { duelTitle, sameMarchArrival, type MarchRoll } from "@app/fx/presentation";
import { useLayoutEffect, useState } from "react";
import { marchBonusText } from "./MarchPanel";
import { explorationGap } from "./TreasureExploration";
import type { DecisionReceipt } from "./decision-status";

export type ReactionButton = "confirm" | "pass" | "muteReactions";
const REPEAT_PRESS_MS = 250;

export interface ManualAnswer {
  scope: string;
  button: ReactionButton;
  at: number;
  receiptPoint: string | null;
  series: string | null;
}

// GameScreenLive 按对局和本席挂载。只有同一实际回合的普通识破或探宝能连续提示。
function reactionSeries(view: ReactionView, turn: number) {
  if (view.kind === "jinnang" && view.counter === undefined) return `识破/${turn}`;
  if (view.kind === "pindian" && view.preview.kind === "treasure") return `探宝/${turn}`;
  return null;
}

export function pindianAnnouncement(
  { preview, userSeat }: PindianReactionView,
  seatLabel: (seat: number) => string,
) {
  const actor = seatLabel(userSeat);
  if (preview.kind === "treasure") {
    const { name, level } = preview.treasure;
    const { roll } = preview.rolls[0];
    return {
      actor,
      subject: "探宝",
      text: `${actor} 探宝`,
      range: `「${name}」${level} 级\n原骰 ${roll} 点 · ${explorationGap(level, roll)}`,
    };
  }
  const subject = duelTitle(preview.kind === "contest" ? preview.name : null);
  const points = preview.rolls.map(({ seat, roll }) => `${seatLabel(seat)} ${roll} 点`).join("、");
  return { actor, subject, text: subject, range: `原骰 ${points}` };
}

/** 每一环沿用原计的公开范围。被询问的座位只决定能否应答。 */
function jinnangRange(
  targets: JinnangReactionView["targets"],
  rootCardId: string,
  board: SeatBoard,
  seatLabel: (seat: number) => string,
) {
  const { ids } = targets;
  if (targets.kind === "seat") {
    const players = ids.map(seatLabel).join("、");
    const card = jinnangCardOf(rootCardId);
    return card.targetDomain === "all-others"
      ? `影响 ${ids.length} 位玩家 · ${players}`
      : `目标 ${players}`;
  }
  if (targets.fireWall !== undefined) {
    const { sourceTileIndex, ownerSeats } = targets.fireWall;
    const cities = ids.map((index) => board.cities[index].tile.name).join("、");
    return `目标 ${board.cities[sourceTileIndex].tile.name} · 受击城池 ${cities} · 城主 ${ownerSeats.map(seatLabel).join("、")}`;
  }
  const { tile, owner } = board.cities[ids[0]];
  if (owner === null) throw new Error(`响应窗缺少目标城 ${tile.name} 的城主`);
  return `目标城池 ${tile.name} · 城主 ${owner.guohao}`;
}

/** 查阅题头只报当前牌指向谁。火烧指向火源，识破指向被拆牌的出牌席。 */
function entryTarget(targets: JinnangReactionView["targets"], board: SeatBoard) {
  const { ids } = targets;
  if (targets.kind === "seat")
    return ids.length === 1 ? board.seats[ids[0]].guohao : `其余${ids.length}席`;
  const index = targets.fireWall === undefined ? ids[0] : targets.fireWall.sourceTileIndex;
  return board.cities[index].tile.name;
}

export function reactionAnnouncement(
  view: ReactionView,
  board: SeatBoard,
  bonuses: MarchRoll["bonuses"],
) {
  const seatLabel = (seat: number) => board.seats[seat].guohao;
  if (view.kind === "pindian") return pindianAnnouncement(view, seatLabel);
  const user = seatLabel(view.userSeat);
  if (view.kind === "march") {
    const city = board.cities[view.tileIndex].tile.name;
    const { die, totalSteps, path } = view;
    const bonus = bonuses
      ? marchBonusText(bonuses)
      : totalSteps > die
        ? `+${totalSteps - die}`
        : "";
    return {
      actor: user,
      subject: `途经${city}`,
      text: `${user} 途经${city} · 城主 ${seatLabel(view.ownerSeat)}`,
      range: `原骰 ${die} 点${bonus && ` ${bonus}`} · ${path.traversed.length}/${totalSteps}`,
    };
  }
  const stack = announcedCards(view);
  const last = counterLinks(stack).at(-1);
  const target = last ? seatLabel(last.target.seat) : entryTarget(view.targets, board);
  const announcement = {
    actor: user,
    subject: `${view.cardId}→${target}`,
    text: `${user} 用「${view.cardId}」`,
  };
  const { seat: rootUserSeat, cardId: rootCardId } = stack.root;
  const range = jinnangRange(view.targets, rootCardId, board, seatLabel);
  if (!last) return { ...announcement, range };
  const verdict = view.counter!.negatesRoot ? "识破" : "恢复";
  const root = seatLabel(rootUserSeat);
  const relation =
    last.order === 1
      ? `将${verdict}${root}的「${rootCardId}」`
      : `目标 ${target} 的「${last.target.cardId}」\n若生效，${verdict} ${root} 的「${rootCardId}」`;
  return {
    ...announcement,
    // 先读本环拆谁与可能的结果，再列原计影响的城池或席位。
    range: `${relation}\n${range}`,
  };
}

export function useReactionPlay(
  seatView: SeatView,
  board: SeatBoard,
  act: SeatAction,
  controller: GameController,
  submission: DecisionReceipt,
) {
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [answer, setAnswer] = useState<ManualAnswer | null>(null);
  const lastAnswer =
    answer !== null &&
    answer.receiptPoint !== null &&
    controller.decisionReceiptAt(answer.receiptPoint) === null
      ? null
      : answer;
  const { decisionPoint, snapshot, reaction: choices } = seatView;
  const receipt = submitted === null ? null : controller.decisionReceiptAt(submitted);
  // 回执先到则等原窗推进。事件先到只保留提交提示，新授权随到随用。
  const awaitingReceipt =
    snapshot.phase === "Playing" &&
    !seatView.autopilotOn &&
    (decisionPoint === null || decisionPoint === submitted) &&
    (receipt === "pending" || (receipt === "accepted" && decisionPoint === submitted));
  useLayoutEffect(() => {
    if (!awaitingReceipt) setSubmitted(null);
  }, [awaitingReceipt]);

  // 应答始终取当前窗的实走路径。仅同一次行军、同一暂驻城可以补上来源名。
  const { pendingReaction, turnNumber } = snapshot;
  const bonuses = useFxStore(({ marchReadout }) => {
    const view = pendingReaction?.view;
    return view?.kind === "march" &&
      marchReadout?.stage === "inspection" &&
      sameMarchArrival(marchReadout, {
        seat: view.userSeat,
        turn: turnNumber,
        tileIndex: view.tileIndex,
      })
      ? marchReadout.bonuses
      : undefined;
  });
  const { identity, scope } = reactionScopeOf(seatView);
  if (scope === null || choices === null)
    return { identity, scope, awaitingReceipt, lastAnswer, window: null };
  const { seq, deadlineAt, selectedCard, canRespond, canConfirm } = choices;
  if (pendingReaction === null) throw new Error(`响应窗 ${seq} 缺少公告`);
  const { view: reaction } = pendingReaction;
  if (deadlineAt === null) throw new Error(`响应窗 ${seq} 缺少截止时刻`);

  const notice = reactionAnnouncement(reaction, board, bonuses);
  const series = reactionSeries(reaction, turnNumber);
  const locked = !canRespond || submission !== null;
  // 防连点只看手动提交时刻。拒绝会打断提示音连续性，但只在原窗允许立即重试。
  const isRepeat = (button: ReactionButton, at: number) =>
    answer !== null &&
    answer.scope !== scope &&
    answer.button === button &&
    at - answer.at < REPEAT_PRESS_MS;
  const submit = (type: ReactionButton) => {
    const at = performance.now();
    if (locked || isRepeat(type, at)) return;
    // 长帧后可能先派发松手，截止计时器尚未锁住按钮。
    if (at >= deadlineAt) {
      useGameStore.getState().pushHint("应答已截止，本次未提交");
      return;
    }
    const result = act({ type });
    if (result.status === "unavailable") {
      useGameStore.getState().pushHint(`应答未提交，${result.reason}`);
    } else if (result.status === "submitted") {
      getAudio().stop("reaction", "fade");
      const receiptPoint =
        decisionPoint !== null && controller.decisionReceiptAt(decisionPoint) === "pending"
          ? decisionPoint
          : null;
      setAnswer({ scope, button: type, at, receiptPoint, series });
      if (receiptPoint !== null) setSubmitted(receiptPoint);
    }
  };

  return {
    identity,
    scope,
    awaitingReceipt,
    lastAnswer,
    window: {
      series,
      deadlineAt,
      durationMs: reaction.windowMs,
      notice,
      hand: {
        playable: choices.playable,
        seq,
        selection: selectedCard,
        onSelect(handIndex: number) {
          if (locked || performance.now() >= deadlineAt) return;
          act({ type: "selectCard", handIndex });
        },
      },
      action: {
        isRepeat,
        confirmEnabled: canConfirm,
        locked,
        submission,
        onConfirm: () => submit("confirm"),
        onDecline: () => submit("pass"),
        onMute: () => submit("muteReactions"),
      },
    },
  };
}
