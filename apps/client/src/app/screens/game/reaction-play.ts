import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { GameController } from "@app/controllers/controller";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type {
  JinnangReactionView,
  PindianReactionView,
  ReactionView,
} from "@dafung/core/engine/reaction-window";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import type {
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { GameDiagnosticDecisions } from "@app/game-diagnostic-record";
import { getAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { sameMarchArrival, type MarchRoll } from "@app/fx/presentation";
import { useLayoutEffect, useState } from "react";
import { marchBonusText } from "./MarchPanel";
import { explorationGap } from "./TreasureExploration";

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
  const subject = "决胜拼点";
  const points = preview.rolls.map(({ seat, roll }) => `${seatLabel(seat)} ${roll} 点`).join("、");
  return { actor, subject, text: subject, range: `原骰 ${points}` };
}

/** 每一环沿用原计的公开范围。被询问的座位只决定能否应答。 */
function jinnangRange(
  { targets, cardId, counter }: JinnangReactionView,
  board: SeatBoard,
  seatLabel: (seat: number) => string,
) {
  const { ids } = targets;
  if (targets.kind === "seat") {
    const players = ids.map(seatLabel).join("、");
    const card = jinnangCardOf(counter === undefined ? cardId : counter.rootCardId);
    return card.targetDomain === "all-others"
      ? `影响 ${ids.length} 位玩家 · ${players}`
      : `目标 ${players}`;
  }
  if (targets.fireWall !== undefined) {
    const { sourceTileIndex, ownerSeats } = targets.fireWall;
    const cities = ids.map((index) => board.cities[index].tile.name).join("、");
    return `目标 ${board.cities[sourceTileIndex].tile.name} · 受击城 ${cities} · 城主 ${ownerSeats.map(seatLabel).join("、")}`;
  }
  const { tile, owner } = board.cities[ids[0]];
  if (owner === null) throw new Error(`响应窗缺少目标城 ${tile.name} 的城主`);
  return `目标城 ${tile.name} · 城主 ${owner.guohao}`;
}

/** 查阅题头只报当前牌指向谁。火烧指向火源，识破指向被拆牌的出牌席。 */
function entryTarget({ targets, counter }: JinnangReactionView, board: SeatBoard) {
  if (counter !== undefined) {
    const last = counter.previous.at(-1);
    return board.seats[last === undefined ? counter.rootUserSeat : last.seat].guohao;
  }
  const { ids } = targets;
  if (targets.kind === "seat")
    return ids.length === 1 ? board.seats[ids[0]].guohao : `其余${ids.length}席`;
  const index = targets.fireWall === undefined ? ids[0] : targets.fireWall.sourceTileIndex;
  return board.cities[index].tile.name;
}

function reactionAnnouncement(view: ReactionView, board: SeatBoard, bonuses: MarchRoll["bonuses"]) {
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
  const announcement = {
    actor: user,
    subject: `${view.cardId}→${entryTarget(view, board)}`,
    text: `${user} 用「${view.cardId}」`,
  };
  const range = jinnangRange(view, board, seatLabel);
  if (view.counter === undefined) return { ...announcement, range };
  const { rootCardId, rootUserSeat, negatesRoot, previous } = view.counter;
  const last = previous.at(-1);
  const verdict = negatesRoot ? "识破" : "恢复";
  const root = seatLabel(rootUserSeat);
  const relation =
    last === undefined
      ? `将${verdict}${root}的「${rootCardId}」`
      : `目标 ${seatLabel(last.seat)} 的「${last.cardId}」\n若生效，${verdict} ${root} 的「${rootCardId}」`;
  return {
    ...announcement,
    // 先读本环拆谁与可能的结果，再列原计影响的城池或席位。
    range: `${relation}\n${range}`,
  };
}

export function reactionDiagnostics(
  choices: SeatInteractionView<GameSnapshot>["reaction"],
  canAct: boolean,
): GameDiagnosticDecisions["reaction"] {
  if (choices === null) return null;
  const { kind, asked, answered, muted, playable } = choices;
  const canDecline = asked && !answered && !muted && canAct;
  return {
    kind,
    asked,
    answered,
    muted,
    canDecline,
    playable: canDecline ? playable.map(({ cardId }) => cardId) : [],
  };
}

export function useReactionPlay(
  seatView: SeatInteractionView<GameSnapshot>,
  board: SeatBoard,
  act: (intent: SeatIntent) => SeatIntentResult,
  controller: GameController,
  pending: boolean,
) {
  const [submitted, setSubmitted] = useState<string | null>(null);
  const { decisionPoint } = seatView;
  const receipt = submitted === null ? null : controller.decisionReceiptAt(submitted);
  // 回执先到则等原窗推进。事件先到只保留提交提示，新授权随到随用。
  const awaitingReceipt =
    seatView.snapshot.phase === "Playing" &&
    !seatView.autopilotOn &&
    (decisionPoint === null || decisionPoint === submitted) &&
    (receipt === "pending" || (receipt === "accepted" && decisionPoint === submitted));
  useLayoutEffect(() => {
    if (!awaitingReceipt) setSubmitted(null);
  }, [awaitingReceipt]);

  // 应答始终取当前窗的实走路径。仅同一次行军、同一暂驻城可以补上来源名。
  const { pendingReaction, turnNumber } = seatView.snapshot;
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
  const play = reactionPlay(seatView, board, act, pending, bonuses, () => {
    if (decisionPoint !== null && controller.decisionReceiptAt(decisionPoint) === "pending")
      setSubmitted(decisionPoint);
  });
  return { ...play, awaitingReceipt };
}

function reactionPlay(
  { snapshot, seat, autopilotOn, reaction: choices }: SeatInteractionView<GameSnapshot>,
  board: SeatBoard,
  act: (intent: SeatIntent) => SeatIntentResult,
  pending: boolean,
  bonuses: MarchRoll["bonuses"],
  onSubmit: () => void,
) {
  // 免询由座位交互层自动回复。在途也不创建本人的提醒、入口或倒计时。
  const seq = choices?.asked && !choices.muted ? choices.seq : null;
  // 已答仍是同一权威窗。提醒的身份跟窗号走，可操作范围另看是否已答。
  const identity = seq !== null ? JSON.stringify([snapshot.gameId, seat, seq]) : null;
  const scope = choices != null && !choices.answered && !autopilotOn ? identity : null;
  if (seq === null || scope === null || choices === null) return { identity, scope, window: null };
  const { pendingReaction } = snapshot;
  if (pendingReaction === null) throw new Error(`响应窗 ${seq} 缺少公告`);
  const { view: reaction } = pendingReaction;
  const { deadlineAt, selectedCard, canRespond, canConfirm } = choices;
  if (deadlineAt === null) throw new Error(`响应窗 ${seq} 缺少截止时刻`);

  const notice = reactionAnnouncement(reaction, board, bonuses);
  const locked = !canRespond || pending;
  const submit = (type: "confirm" | "pass" | "muteReactions") => {
    if (locked) return;
    // 长帧后可能先派发松手，截止计时器尚未锁住按钮。
    if (performance.now() >= deadlineAt) {
      useGameStore.getState().pushHint("应答已截止，本次未提交");
      return;
    }
    const result = act({ type });
    if (result.status === "unavailable") {
      useGameStore.getState().pushHint(`应答未提交，${result.reason}`);
    } else if (result.status === "submitted") {
      getAudio().stop("reaction", "fade");
      onSubmit();
    }
  };

  return {
    identity,
    scope,
    window: {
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
        confirmEnabled: canConfirm,
        locked,
        pending,
        onConfirm: () => submit("confirm"),
        onDecline: () => submit("pass"),
        onMute: () => submit("muteReactions"),
      },
    },
  };
}
