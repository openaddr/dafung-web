import { useMemo } from "react";
import type { SeatView } from "@app/store/gameStore";
import { tileIndexOfProperty, type Board } from "@dafung/core/engine/board";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { cardSourceSeat, useFxStore } from "@app/fx/fxStore";
import { seatDraw, seatSupplements, visibleDraw } from "@app/fx/hand-draw";
import { strikeFrames, type StrikeFrame } from "@app/fx/city-strike";
import { contestSettling } from "@app/fx/contest-standings";
import { visibleActions } from "@app/fx/action-visibility";
import type { TurnOpeningEvent } from "@app/fx/presentation";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { pendingMarchOrder } from "./MarchPanel";
import type { useMatchSeats } from "./match-seats";
import type { useReactionResponse } from "./reaction-response";
import { decisionScrollOf } from "./scroll/scroll-decision";
import type { CapitalPickPresentation } from "./useCapitalPick";

type Seats = ReturnType<typeof useMatchSeats>;

type SeatResponse = Pick<
  ReturnType<typeof useReactionResponse>,
  "reactionVisible" | "reactionLocked" | "waitForReaction"
>;

/** 同批燃烧可由多人施加。无盾城等扣防时才读出来源，不能借用本回合的行动席。 */
function useSeatSources(frame: StrikeFrame | null) {
  const card = useFxStore(cardSourceSeat);
  const mover = useFxStore(({ marchReadout }) =>
    marchReadout?.stage === "moving" ? marchReadout.seat : null,
  );
  const sources = new Map<number, string>();
  if (card !== null) sources.set(card, "出手");
  if (frame !== null) {
    for (const { loss, stage } of strikeFrames(frame)) {
      if (loss === null || loss.sourceSeat === null) continue;
      if (loss.shieldLoss === 0 && (stage === "shield" || loss.defenseLoss === 0)) continue;
      sources.set(loss.sourceSeat, loss.origin === "burning" ? "燃烧来源" : "伤害来源");
    }
  }
  return { sources, mover };
}

export const decisionLabel = {
  action: "当前行动",
  inspection: "拦检待答",
  reply: "待答",
  trade: "当前行动，珍宝交易",
  debt: "当前行动，破产清算",
  prize: "当前行动，竞赛领奖",
};

type DecisionMark = { seat: number; role: keyof typeof decisionLabel };

/** 只有需要抉择的阶段才有决策签。decisionOwner 在自动结算期间仍指向行动席。 */
function publicDecision(
  { snapshot, seat, interactive }: SeatView,
  response: SeatResponse,
  prizePending: boolean,
  choosingSkill: boolean,
): DecisionMark | null {
  if (snapshot.phase !== "Playing") return null;
  switch (snapshot.turnPhase) {
    case "AwaitingReaction": {
      // 识破与拼点只标本席可答。拦检城主随行军公告公开。
      const reaction = snapshot.pendingReaction!.view;
      if (reaction.kind === "march" && reaction.ownerSeat !== seat)
        return { seat: reaction.ownerSeat, role: "inspection" };
      if (!response.reactionVisible || response.reactionLocked) return null;
      return { seat, role: reaction.kind === "march" ? "inspection" : "reply" };
    }
    case "AwaitingRoundSkillDraft":
      return choosingSkill && interactive ? { seat, role: "action" } : null;
    case "AwaitingContestPrize":
      return prizePending ? null : { seat: snapshot.decisionOwner, role: "prize" };
    case "AwaitingTreasureOwner":
      return { seat: snapshot.decisionOwner, role: "trade" };
    case "AwaitingBankruptcySettle":
      return { seat: snapshot.decisionOwner, role: "debt" };
    case "AwaitingJinnang":
    case "AwaitingDecision":
    case "AwaitingSkillSwap":
      return { seat: snapshot.decisionOwner, role: "action" };
    case "Roll":
    case "Land":
    case "EndTurn":
    case "GameOver":
      return null;
  }
}

/** 本席抉择只由房间授予。提交在途保留原面板，是否还能提交始终由控制器决定。 */
export function useSeatDecisions(
  view: SeatView,
  board: Board,
  { seatBoard, playback, progress, approaching, pendingCashRounds }: Seats,
  response: SeatResponse,
) {
  const { snapshot, decisionPoint, decisionOptions, autopilotOn, roundSkillDraft, treasure } = view;
  const { turnPhase, turnNumber, activeIndex, treasureVisitor } = snapshot;
  // 领奖席随守城收益和拼点判词揭晓，归座时没有待播判词。
  const contestVerdictPending = useFxStore(({ pendingDuels }) =>
    pendingDuels.some(({ contest }) => contest === snapshot.trendContest?.name),
  );
  const settlingContest = contestSettling(snapshot, playback, pendingCashRounds);
  const prizePending =
    turnPhase === "AwaitingContestPrize" && (settlingContest || contestVerdictPending);
  const scrollDecision = prizePending ? null : decisionScrollOf(view);
  const point = autopilotOn ? null : decisionPoint;
  const land =
    point !== null && decisionOptions?.kind === "landDecision"
      ? { point, decision: decisionOptions }
      : null;
  const ownerTrade = point !== null && treasure !== null ? { point, view: treasure } : null;
  // 已确认的选技摘要仍含候选，但没有新的决策点。
  const roundSkill =
    point !== null && decisionOptions?.kind === "roundSkillDraft" && roundSkillDraft !== null
      ? { point, view: roundSkillDraft }
      : null;
  const priority =
    !response.waitForReaction &&
    (ownerTrade !== null || land !== null || roundSkill !== null || scrollDecision !== null)
      ? point
      : null;
  const confirmed =
    view.reaction?.answered && !response.waitForReaction
      ? "已答"
      : turnPhase === "AwaitingRoundSkillDraft" && roundSkillDraft?.confirmedSkillId
        ? "已确认技能选择"
        : null;
  const settlingTrade = turnPhase === "AwaitingBankruptcySettle" && treasureVisitor !== null;
  if (turnPhase === "AwaitingTreasureOwner" && treasureVisitor === null)
    throw new Error("珍宝交易缺少落格城池及城主");
  const visitTile =
    (turnPhase === "AwaitingTreasureOwner" || settlingTrade) && treasureVisitor !== null
      ? tileIndexOfProperty(board, treasureVisitor.propertyId)
      : null;
  const landing =
    land === null
      ? null
      : { seat: activeIndex, turn: turnNumber, tileIndex: land.decision.landing.tileIndex };
  // 旁观席棋子仍在路上时，交易城主跟随实际落位显示。
  const trade =
    visitTile !== null &&
    approaching?.turn !== turnNumber &&
    (point !== null || progress === null || (progress.marching && progress.turn === turnNumber))
      ? {
          visitor: seatBoard.seats[activeIndex],
          city: seatBoard.cities[visitTile],
          settlingTrade,
          landing: { seat: activeIndex, turn: turnNumber, tileIndex: visitTile },
        }
      : null;
  const waitingForLanding =
    turnPhase === "AwaitingDecision" &&
    land === null &&
    (progress?.marching || approaching?.turn === turnNumber);
  const decision =
    (visitTile !== null && trade === null) || waitingForLanding
      ? null
      : publicDecision(view, response, prizePending, roundSkill !== null);
  return {
    scrollDecision,
    priority,
    land,
    landing,
    ownerTrade,
    roundSkill,
    confirmed,
    decision,
    trade,
    waitingTrade(peeking: boolean) {
      if (trade === null || ownerTrade !== null) return null;
      if (trade.settlingTrade ? activeIndex === view.seat && !peeking : peeking) return null;
      return trade;
    },
  };
}

/** 磨枪自用即生效。旁观时只计本回合已经亮出的牌，不提前借用批末的累计值。 */
function revealedSharpening(group: PublicActionGroup, seat: number) {
  let bonus = 0;
  for (const { source } of group.actions) {
    if (source.kind !== "jinnang" || source.seat !== seat) continue;
    const { effect } = jinnangCardOf(source.cardId);
    if (effect.kind === "cityDamageBonus") bonus += effect.amount;
  }
  return bonus;
}

/** 实际回合由开场和公开进度确定。轮末借用末席的回合号，决胜拼点和选技没有回合旗。 */
function visibleTurnOf(
  { snapshot, decisionPoint, autopilotOn, seat }: SeatView,
  { trade, confirmed }: ReturnType<typeof useSeatDecisions>,
  { progress, playback }: Seats,
  groups: readonly PublicActionGroup[],
  opening: TurnOpeningEvent | null,
) {
  const liveWindow = snapshot.pendingReaction?.view;
  const presenting =
    progress !== null &&
    liveWindow === undefined &&
    trade === null &&
    confirmed === null &&
    (decisionPoint === null || autopilotOn);
  // 出牌授权已经交棒。结束出牌进入自动掷骰时不退回上一席，旧路上的账目仍按进度揭晓。
  const handed =
    presenting &&
    opening !== null &&
    opening.gameId === snapshot.gameId &&
    opening.seat === seat &&
    opening.turn > progress.turn;
  const visible = handed ? opening : presenting ? progress : null;
  const visibleRound = visible === null ? snapshot.round : visible.round;
  const choosingSkills =
    snapshot.turnPhase === "AwaitingRoundSkillDraft" && visibleRound === snapshot.round;
  const number = visible === null ? snapshot.turnNumber : visible.turn;
  const group = visibleActions(groups, presenting ? progress : null).find(
    (entry) => entry.kind === "turn" && entry.turn === number,
  );
  // 回合摸牌只留到下一次行动，跟随公开进度，不读取最终持牌数。
  const draw = group && visibleDraw(group.actions[0], progress?.seq, playback.pending);
  const owner = handed
    ? seat
    : presenting
      ? group?.actions.some(({ id }) => id === progress.actionId)
        ? group.seat
        : undefined
      : snapshot.activeIndex;
  const outsideTurn =
    choosingSkills ||
    owner === undefined ||
    (!presenting && snapshot.turnPhase === "AwaitingContestPrize") ||
    (liveWindow?.kind === "pindian" && liveWindow.preview.kind !== "treasure");
  const turn =
    !outsideTurn && snapshot.phase === "Playing" && !snapshot.players[owner].isBankrupt
      ? {
          seat: owner,
          number,
          sharpen:
            presenting && !handed ? revealedSharpening(group!, owner) : snapshot.cityDamageBonus,
          extra: handed
            ? groups.some((entry) => entry.kind === "turn" && entry.turn === number && entry.extra)
            : group?.extra === true,
          // 公开自用的挟天子以令诸侯只预约下一回合，实际开始才切换回合号。
          reserved:
            group?.actions.some(
              ({ source }) =>
                source.kind === "jinnang" &&
                source.seat === owner &&
                jinnangCardOf(source.cardId).effect.kind === "extraTurn",
            ) === true,
        }
      : null;
  return {
    visibleRound,
    visibleTurn: outsideTurn ? null : number,
    choosingSkills,
    turn,
    draw: draw?.origin === "turn" && draw.seat === turn?.seat ? draw : undefined,
    presenting,
    marchOrder: turn === null ? null : pendingMarchOrder(group, snapshot),
  };
}

/** 回合、抉择和演出来源各自归席。查阅、手动定位与资源页切换不参与判断。 */
export function useSeatRoles(
  view: SeatView,
  seats: Seats,
  decisions: ReturnType<typeof useSeatDecisions>,
  groups: readonly PublicActionGroup[],
  opening: CapitalPickPresentation | null,
) {
  const { snapshot, seat: self } = view;
  const handed = useFxStore(({ turnOpening }) => turnOpening && turnOpening.event);
  const { turn, draw, presenting, marchOrder, ...timeline } = visibleTurnOf(
    view,
    decisions,
    seats,
    groups,
    handed,
  );
  const { sources, mover } = useSeatSources(seats.playback.frame);
  const { handChanges } = seats;
  const supplements = useMemo(
    () => seatSupplements(groups, seats.progress?.seq, seats.playback.pending),
    [groups, seats.progress?.seq, seats.playback.pending],
  );
  const draws = useMemo(
    () => handChanges.map((next, seat) => seatDraw(snapshot, groups, seat, next, draw)),
    [snapshot, groups, handChanges, draw],
  );
  // 旁观席先看完上回合，不把旧演出的出手者或下一回合的决定标在这一拍。
  const active =
    opening !== null ||
    decisions.confirmed !== null ||
    (presenting && turn?.number !== snapshot.turnNumber)
      ? null
      : decisions.decision;
  const acting: DecisionMark | null =
    opening === null ? active : { seat: opening.activeSeat, role: "action" };
  const current = opening === null ? turn : null;
  const rows = snapshot.players.map((_, seat) => ({
    self: seat === self,
    active: seat === acting?.seat ? acting.role : null,
    confirmed: seat === self ? decisions.confirmed : null,
    turn: current?.seat === seat ? current : null,
    draw: opening === null ? draws[seat] : undefined,
    supplement: opening === null ? supplements.get(seat) : undefined,
    moving: mover === seat,
    source: sources.get(seat),
    marchOrder: seat === turn?.seat && marchOrder && marchOrder.orderSteps > 0 ? marchOrder : null,
  }));
  return {
    ...timeline,
    marchOrder,
    rows,
    actingSeat: acting === null ? null : acting.seat,
    actor: active === null ? null : seats.tokenBoard.seats[active.seat],
    turnSeat: current === null ? null : current.seat,
    rolling: current !== null && seats.progress === null && snapshot.turnPhase === "Roll",
    turnLabel:
      current === null
        ? null
        : `第${timeline.visibleRound}轮，第${current.number}回合，回合方${snapshot.players[current.seat].guohao}${current.extra ? "，额外回合" : ""}`,
  };
}

export type SeatRoles = ReturnType<typeof useSeatRoles>;
