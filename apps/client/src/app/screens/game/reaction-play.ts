import type { Board } from "@dafung/core/engine/board";
import type { GameController } from "@app/controllers/controller";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type { PindianReactionView, ReactionView } from "@dafung/core/engine/reaction-window";
import type { GameSnapshot } from "@app/store/gameStore";
import type {
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { GameDiagnosticDecisions } from "@app/game-diagnostic-record";
import { getAudio } from "@app/fx/audio";
import { useLayoutEffect, useState } from "react";

export function pindianAnnouncement(
  { preview, userSeat }: PindianReactionView,
  seatLabel: (seat: number) => string,
) {
  const actor = seatLabel(userSeat);
  const points = preview.rolls.map(({ seat, roll }) => `${seatLabel(seat)} ${roll} 点`).join("、");
  if (preview.kind === "treasure") {
    const { name, level } = preview.treasure;
    return {
      actor,
      subject: "探宝",
      text: `${actor} 探宝`,
      range: `「${name}」${level} 级 · ${points}`,
    };
  }
  const subject = preview.kind === "duel" ? "连环计" : "决胜拼点";
  return { actor, subject, text: subject, range: points };
}

function reactionAnnouncement(
  view: ReactionView,
  seatLabel: (seat: number) => string,
  cityName: (tileIndex: number) => string,
) {
  if (view.kind === "pindian") return pindianAnnouncement(view, seatLabel);
  const user = seatLabel(view.userSeat);
  if (view.kind === "march") {
    const city = cityName(view.tileIndex);
    return {
      actor: user,
      subject: `途经${city}`,
      text: `${user} 行军途经`,
      range: `${seatLabel(view.ownerSeat)} 的「${city}」`,
    };
  }
  const announcement = {
    actor: user,
    subject: view.cardId,
    text: `${user} 用「${view.cardId}」`,
  };
  const { kind, ids } = view.targets;
  const label = kind === "city" ? cityName : seatLabel;
  if (view.counter != null) {
    const { rootCardId, rootUserSeat, negatesRoot } = view.counter;
    const objects = ids.map(label).join("、");
    const root = `${seatLabel(rootUserSeat)} 的「${rootCardId}」`;
    return {
      ...announcement,
      range: `${negatesRoot ? "识破" : "恢复"} ${root}${objects ? ` · ${objects}` : ""}`,
    };
  }
  const card = jinnangCardOf(view.cardId);
  if (kind === "city") {
    const range = card.effect.kind === "fireWall" ? "受击城" : "目标城";
    return { ...announcement, range: `${range} ${ids.map(label).join("、")}` };
  }
  if (card.targetDomain === "all-others")
    return { ...announcement, range: `影响 ${ids.length} 位玩家` };
  return {
    ...announcement,
    range:
      ids.length === 1 && ids[0] === view.userSeat
        ? "影响自身"
        : `影响 ${ids.map(label).join("、")}`,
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
  board: Board,
  hand: readonly string[],
  act: (intent: SeatIntent) => SeatIntentResult,
  controller: GameController,
  pending: boolean,
) {
  const [submitted, setSubmitted] = useState<{
    point: string;
    view: typeof seatView;
    hand: typeof hand;
  } | null>(null);
  const { decisionPoint } = seatView;
  const receipt = submitted === null ? null : controller.decisionReceiptAt(submitted.point);
  // 事件与回执都可能先到。原窗仍有效时，受理回执也要等到权威应答或换步。
  const retained =
    submitted !== null &&
    (receipt === "pending" ||
      (receipt === "accepted" &&
        decisionPoint === submitted.point &&
        seatView.reaction?.answered === false))
      ? submitted
      : null;
  useLayoutEffect(() => {
    if (submitted !== null && retained === null) setSubmitted(null);
  }, [submitted, retained]);

  const play = reactionPlay(
    retained?.view ?? seatView,
    board,
    act,
    pending || retained !== null,
    () => {
      if (decisionPoint !== null && controller.decisionReceiptAt(decisionPoint) === "pending")
        setSubmitted({ point: decisionPoint, view: seatView, hand });
    },
  );
  return { ...play, cards: retained?.hand ?? hand, awaitingReceipt: retained !== null };
}

function reactionPlay(
  { snapshot, seat, autopilotOn, reaction: choices }: SeatInteractionView<GameSnapshot>,
  board: Board,
  act: (intent: SeatIntent) => SeatIntentResult,
  pending: boolean,
  onSubmit: () => void,
) {
  const seq = choices?.asked ? choices.seq : null;
  // 已答仍是同一权威窗。提醒的身份跟窗号走，可操作范围另看是否已答。
  const identity = seq !== null ? JSON.stringify([snapshot.gameId, seat, seq]) : null;
  const scope = choices != null && !choices.answered && !autopilotOn ? identity : null;
  if (seq === null || scope === null || choices === null || (choices.muted && !pending))
    return { identity, scope, window: null };
  const { pendingReaction } = snapshot;
  if (pendingReaction === null) throw new Error(`反应窗 ${seq} 缺少公告`);
  const { view: reaction } = pendingReaction;
  const { deadlineAt, selectedCard, canRespond, canConfirm } = choices;
  if (deadlineAt === null) throw new Error(`反应窗 ${seq} 缺少截止时刻`);

  const seatLabel = (seat: number) => snapshot.players[seat].guohao;
  const cityName = (tileIndex: number) => board.at(tileIndex).name;
  const notice = reactionAnnouncement(reaction, seatLabel, cityName);
  const canAnswer = () => canRespond && !pending && performance.now() < deadlineAt;
  const submit = (type: "confirm" | "pass" | "muteReactions") => {
    if (!canAnswer()) return;
    getAudio().stop("reaction", "fade");
    if (act({ type }).status === "submitted") onSubmit();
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
          if (!canAnswer()) return;
          const result = act({ type: "selectCard", handIndex });
          if (result.status === "draft" && handIndex !== selectedCard?.handIndex)
            getAudio().play("jinnangSelect");
        },
      },
      action: {
        confirmEnabled: canConfirm,
        locked: !canRespond || pending,
        pending,
        onConfirm: () => submit("confirm"),
        onDecline: () => submit("pass"),
        onMute: () => submit("muteReactions"),
      },
    },
  };
}
