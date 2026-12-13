import { tileIndexOfProperty, type Board } from "@dafung/core/engine/board";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { ReactionView } from "@dafung/core/engine/reaction-window";
import type { SeatPresentationState, SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { createStore } from "zustand/vanilla";
import {
  strikeFrames,
  type CityStrike,
  type StrikeResult,
  type StrikePlayback,
} from "./city-strike";
import { broadcastResponse, formatBroadcastNotice } from "./broadcast-notice";
import {
  collectCitySettlement,
  createCitySettlementCursor,
  recordMatchNotice,
  recordTreasureTrade,
  type CitySettlementReadout,
} from "./city-settlement";
import { treasureExplorationOf, treasureTransfers } from "./event-extract";
import type {
  MarchArrival,
  MarchCityDraw,
  TreasureDelivery,
  TreasureExplorationEvent,
} from "./presentation";

type GroupKind = "turn" | "roundStart" | "roundEnd";

export interface BroadcastGroup {
  readonly id: string;
  readonly kind: GroupKind;
  readonly round: number;
  /** 实际回次。轮首跟随即将开始的首回合，轮末跟随刚结束的末回合。 */
  readonly turn: number;
  readonly actions: readonly BroadcastAction[];
}

type BroadcastActionSource =
  | { kind: "jinnang"; seat: number; cardId: string }
  | { kind: "skill"; seat: number; skillId: string }
  | { kind: "march" | "explore"; seat: number }
  | { kind: "duel" | "trade" | "settlement"; seat: number | null };

type BroadcastMarchArrival = Pick<
  MarchArrival,
  "tileIndex" | "cityName" | "walked" | "capitalHalt" | "interceptedBy"
>;

export interface BroadcastMarch {
  readonly seat: number;
  readonly die: number | null;
  readonly totalSteps: number | null;
  readonly arrival: BroadcastMarchArrival | null;
  readonly passedDraws: readonly MarchCityDraw[];
  readonly arrivedDraws: readonly MarchCityDraw[];
}

type ResolvedDuel = Pick<Extract<GameEvent, { kind: "duelResolved" }>, "sides" | "winnerSeat">;

export interface BroadcastAction {
  readonly id: number;
  readonly source: BroadcastActionSource;
  readonly receipts: CitySettlementReadout;
  readonly strike?: { target: CityStrike; before: CitySettlementReadout };
  readonly trade?: { payment: TreasureDelivery; before: CitySettlementReadout };
  readonly levy?: { first: GameEvent; before: CitySettlementReadout };
  readonly march: BroadcastMarch | null;
  readonly exploration: TreasureExplorationEvent | null;
  readonly duel: ResolvedDuel | null;
}

/** 折叠时保留整项回执。点开详情直接读原项，收起的摘要随实际命中、归账揭晓。 */
export function visibleStrikeAction(
  action: BroadcastAction,
  { pending, frame }: StrikePlayback,
): BroadcastAction {
  // 保留交割前已公开的变卖与升级，收付和后续技能摘要等卖家的铜钱抵达。
  if (action.trade && pending.includes(action.trade.payment))
    action = { ...action, receipts: action.trade.before };
  const { levy } = action;
  if (levy && pending.some((item) => item.kind === "levy" && item.first === levy.first))
    return { ...action, receipts: levy.before };
  if (
    action.receipts.some(
      (row) =>
        row.kind === "round" &&
        pending.some((item) => item.kind === "cityIncome" && item.round === row.number),
    )
  )
    return { ...action, receipts: action.receipts.filter((row) => row.kind !== "round") };
  const { strike } = action;
  if (
    !strike ||
    !pending.some((item) => item.kind === "strikeResult" && item.strike === strike.target)
  )
    return action;
  // 公道买卖的升级与交割可跨批。升级待播只延后城况，收付始终取实际交割回执。
  if (action.source.kind === "trade")
    return { ...action, receipts: action.receipts.filter((row) => row.kind !== "city") };
  if (frame?.group && frame.group.cities[0].strike === strike.target) {
    const cities = strikeFrames(frame);
    const receipts = action.receipts
      .filter((row) => {
        if (row.kind !== "city") return true;
        const city = cities.find(({ strike }) => strike.tileIndex === row.tileIndex);
        if (!city || !city.loss) return true;
        return (
          city.stage === "paid" ||
          city.stage === "rebuilt" ||
          city.stage === "taken" ||
          city.stage === "retained" ||
          (city.stage === "defense" && (city.loss.impact === "hit" || city.loss.impact === null))
        );
      })
      .map((row) =>
        row.kind === "city"
          ? { ...row, cash: row.cash.filter(({ kind }) => kind === "capitalLoss") }
          : row,
      );
    return { ...action, receipts };
  }
  const hit =
    frame?.strike === strike.target &&
    frame.loss !== null &&
    (frame.stage === "rebuilt" ||
      frame.stage === "taken" ||
      frame.stage === "capitalBreach" ||
      frame.stage === "retained" ||
      (frame.stage === "defense" &&
        frame.loss.takeover === null &&
        frame.loss.level === frame.loss.beforeLevel));
  const receipts = hit
    ? action.receipts.map((row) => {
        if (row.kind !== "city") return row;
        const cash =
          frame.stage === "retained"
            ? row.cash.filter((payment) => payment.kind === "capitalLoss")
            : [];
        return { ...row, cash };
      })
    : strike.before.filter((row) => row.kind === "notice" && row.response === undefined);
  return { ...action, receipts };
}

const PREVIOUS_TURNS = 2;
const GROUP_ORDER: Record<GroupKind, number> = { roundEnd: 2, turn: 1, roundStart: 0 };

function reactionSource(view: ReactionView): BroadcastActionSource {
  switch (view.kind) {
    case "jinnang":
      return view.counter === undefined
        ? { kind: "jinnang", seat: view.userSeat, cardId: view.cardId }
        : { kind: "jinnang", seat: view.counter.rootUserSeat, cardId: view.counter.rootCardId };
    case "march":
      return { kind: "march", seat: view.userSeat };
    case "pindian":
      return view.preview.kind === "treasure"
        ? { kind: "explore", seat: view.userSeat }
        : { kind: "duel", seat: null };
  }
}

function reactionActionSeq(seq: number, view: ReactionView): number {
  return view.kind === "jinnang" && view.counter !== undefined ? view.counter.rootSeq : seq;
}

/** 按权威事件到达顺序收录。演出是否入队、快进或作废，不改变已经收录的播报。 */
export class RecentBroadcast {
  readonly store = createStore<readonly BroadcastGroup[]>(() => []);

  private gameId: string | null = null;
  private round: number | null = null;
  private turn = 0;
  private groupKind: GroupKind = "turn";
  private groups: readonly BroadcastGroup[] = [];
  private action: BroadcastAction | null = null;
  private nextId = 0;
  private preparingMarch = false;
  private city = createCitySettlementCursor();
  private lastDamage: Extract<GameEvent, { kind: "propertyDamaged" }> | undefined;
  private reaction: { actionSeq: number; source: BroadcastActionSource } | null = null;

  clear(): void {
    this.reset(null);
    this.publish();
  }

  /** 摘要校准后，同一响应行动、交易来访或决策点继续接收明细。 */
  calibrate(snapshot: SeatSnapshot, board: Board, sameDecision: boolean): void {
    if (snapshot.gameId !== this.gameId) this.reset(snapshot.gameId);
    const { activeIndex, pendingReaction, round, treasureVisitor, turnNumber, turnPhase } =
      snapshot;
    const sameScope = this.round === round && this.turn === turnNumber;
    const reaction =
      pendingReaction === null
        ? null
        : {
            actionSeq: reactionActionSeq(pendingReaction.seq, pendingReaction.view),
            source: reactionSource(pendingReaction.view),
          };
    const sameReaction = reaction !== null && this.reaction?.actionSeq === reaction.actionSeq;
    // 放行后继续同次行军，下一城的拦检有独立窗号。
    const sameMarch =
      turnPhase === "AwaitingReaction" &&
      reaction?.source.kind === "march" &&
      this.action?.march?.arrival === null &&
      this.action.march.seat === reaction.source.seat;
    const visit =
      treasureVisitor !== null &&
      (turnPhase === "AwaitingTreasureOwner" || turnPhase === "AwaitingBankruptcySettle")
        ? {
            seat: activeIndex,
            sellerSeat: treasureVisitor.ownerIdx,
            turn: turnNumber,
            tileIndex: tileIndexOfProperty(board, treasureVisitor.propertyId),
          }
        : null;
    const previousVisit = this.city.visit;
    const sameVisit =
      visit !== null &&
      previousVisit !== null &&
      visit.turn === previousVisit.turn &&
      visit.seat === previousVisit.seat &&
      visit.sellerSeat === previousVisit.sellerSeat &&
      visit.tileIndex === previousVisit.tileIndex;
    const continuesAction =
      this.action?.source.kind === "trade" ? sameVisit : sameReaction || sameMarch || sameDecision;
    if (!sameScope || !continuesAction) {
      this.closeAction();
      this.city = createCitySettlementCursor();
    }
    this.round = round;
    this.turn = turnNumber;
    if (snapshot.turnPhase === "AwaitingRoundSkillDraft") this.groupKind = "roundStart";
    else if (!sameScope) this.groupKind = "turn";
    this.reaction = reaction;
    if (pendingReaction?.view.kind === "march" && this.action === null) {
      const { userSeat: seat, die, totalSteps } = pendingReaction.view;
      this.action = {
        ...this.createAction({ kind: "march", seat }),
        march: { seat, die, totalSteps, arrival: null, passedDraws: [], arrivedDraws: [] },
      };
    }
    if (visit !== null) {
      if (this.action?.source.kind !== "trade")
        this.openAction({ kind: "trade", seat: visit.seat });
      this.city.visit = visit;
    }
    this.publish();
  }

  accept(
    state: SeatPresentationState,
    events: readonly GameEvent[],
    results: readonly StrikeResult[] = [],
  ): void {
    if (this.gameId !== state.gameId) this.reset(state.gameId);
    const { trades } = treasureTransfers(events);
    let nextResult = 0;
    for (const [i, event] of events.entries()) {
      const strike = results[nextResult]?.eventIndex === i ? results[nextResult++].strike : null;
      this.moveTo(event);
      if (event.turn === 0) continue;
      this.routeAction(state, event);
      collectCitySettlement(this.city, state, event, true, this.lastDamage);
      this.lastDamage = event.kind === "propertyDamaged" ? event : undefined;

      if (event.kind === "treasureTraded") {
        const treasure = trades.get(event);
        if (treasure === undefined) throw new Error(`珍宝交割缺少得宝回执：${event.treasureId}`);
        recordTreasureTrade(this.city, event, treasure);
      }
      const march = this.readMarch(state, event);
      const notice =
        march !== null && (event.kind === "marchArrived" || event.kind === "jinnangDrawn")
          ? null
          : formatBroadcastNotice(state, event);
      if (notice !== null)
        recordMatchNotice(this.city, event.turn, notice, broadcastResponse(state, event));
      const exploration =
        event.kind === "treasureExplored" ? treasureExplorationOf(state, event, events, i) : null;
      const duel =
        event.kind === "duelResolved" ? { sides: event.sides, winnerSeat: event.winnerSeat } : null;
      const receipts = this.city.readout;
      if (
        march !== null ||
        exploration !== null ||
        duel !== null ||
        (receipts !== null && receipts !== this.action?.receipts)
      ) {
        const action = this.action ?? this.createAction({ kind: "settlement", seat: event.seat });
        this.update({
          ...action,
          ...(strike !== null && { strike: { target: strike, before: action.receipts } }),
          ...(event.kind === "treasureTraded" && {
            trade: { payment: event, before: action.receipts },
          }),
          ...(event.kind === "cashChanged" &&
            event.reason === "levyAll" &&
            event.delta < 0 &&
            !action.levy && {
              levy: { first: event, before: action.receipts },
            }),
          ...(receipts !== null && { receipts }),
          ...(march !== null && { march }),
          ...(exploration !== null && { exploration }),
          ...(duel !== null && { duel }),
        });
      }
      if (event.kind === "duelResolved") this.closeAction();
    }
    this.publish();
  }

  private reset(gameId: string | null): void {
    this.gameId = gameId;
    this.round = null;
    this.turn = 0;
    this.groupKind = "turn";
    this.groups = [];
    this.nextId = 0;
    this.closeAction();
    this.city = createCitySettlementCursor();
  }

  private closeAction(): void {
    this.action = null;
    this.preparingMarch = false;
    this.city.readout = null;
    this.city.saleProceeds = 0;
    this.reaction = null;
    this.lastDamage = undefined;
  }

  private moveTo(event: GameEvent): void {
    if (event.turn > this.turn) {
      this.closeAction();
      this.city = createCitySettlementCursor();
      this.turn = event.turn;
      this.groupKind = "turn";
    } else if (event.kind === "roundEnded") {
      this.closeAction();
      this.groupKind = "roundEnd";
    } else if (
      event.kind === "roundSkillDraftOpened" ||
      event.kind === "roundStarted" ||
      (this.round !== null && this.round !== event.round)
    ) {
      if (this.groupKind !== "roundStart") {
        this.closeAction();
      }
      this.groupKind = "roundStart";
    }
    this.round = event.round;
  }

  private createAction(source: BroadcastActionSource): BroadcastAction {
    return { id: this.nextId++, source, receipts: [], march: null, exploration: null, duel: null };
  }

  private openAction(source: BroadcastActionSource): void {
    this.closeAction();
    this.action = this.createAction(source);
  }

  private routeAction(state: SeatPresentationState, event: GameEvent): void {
    const current = this.action?.source.kind;
    const seat = () => eventSeat(state.players, event);
    switch (event.kind) {
      case "diceRolled":
      case "skillFired": {
        const beforeRoll = event.kind === "skillFired";
        if (beforeRoll && event.moment !== "BeforeMarch" && event.moment !== "BeforeRoll") break;
        const source = { kind: "march", seat: seat() } as const;
        if (!this.preparingMarch) this.openAction(source);
        else if (!beforeRoll) this.action = { ...this.action!, source };
        this.preparingMarch = beforeRoll;
        break;
      }
      case "jinnangAnnounced":
        if (event.reaction !== true) {
          this.openAction({ kind: "jinnang", seat: seat(), cardId: event.cardId });
        }
        break;
      case "skillActivated":
        this.openAction({ kind: "skill", seat: seat(), skillId: event.skillId });
        break;
      case "skillGained":
        if (current !== "jinnang")
          this.openAction({ kind: "skill", seat: seat(), skillId: event.skillId });
        break;
      case "marchArrived":
      case "capitalHalt":
        if (current !== "march") this.openAction({ kind: "march", seat: seat() });
        break;
      case "landingResolved":
        if (event.treasureVisitor !== null) this.openAction({ kind: "trade", seat: seat() });
        break;
      case "propertyBought":
        this.openAction({ kind: "settlement", seat: seat() });
        break;
      case "propertyUpgraded":
        if (current !== "trade") this.openAction({ kind: "settlement", seat: seat() });
        break;
      case "treasureReserved":
        if (current !== "trade") this.openAction({ kind: "trade", seat: null });
        break;
      case "treasureTraded":
        if (current !== "trade") this.openAction({ kind: "trade", seat: event.buyerSeat });
        else if (this.action !== null && this.action.source.seat === null) {
          this.action = { ...this.action, source: { kind: "trade", seat: event.buyerSeat } };
        }
        break;
      case "reactionOpened": {
        const source = reactionSource(event.view);
        const actionSeq = reactionActionSeq(event.seq, event.view);
        const differentRoot =
          source.kind === "jinnang" &&
          this.reaction?.source.kind === "jinnang" &&
          this.reaction.actionSeq !== actionSeq;
        if (
          this.action === null ||
          differentRoot ||
          (current !== "jinnang" && current !== source.kind)
        ) {
          this.openAction(source);
        }
        this.reaction = { actionSeq, source };
        break;
      }
      case "reactionAnswered":
        if (this.action === null && this.reaction !== null) {
          const { source } = this.reaction;
          this.openAction(source);
        }
        break;
      case "treasureExplored":
        if (current !== "jinnang" && current !== "explore") {
          this.openAction({ kind: "explore", seat: seat() });
        }
        break;
      case "duelResolved":
        if (current !== "duel") this.openAction({ kind: "duel", seat: null });
        break;
      case "jinnangPhaseResumed":
      case "turnEnded":
        this.closeAction();
        break;
    }
  }

  private readMarch(state: SeatPresentationState, event: GameEvent): BroadcastMarch | null {
    if (
      event.kind !== "diceRolled" &&
      event.kind !== "marchArrived" &&
      event.kind !== "capitalHalt" &&
      (event.kind !== "jinnangDrawn" || event.reason === "turnStart")
    )
      return null;
    if (this.action?.source.kind !== "march") return null;
    const seat = eventSeat(state.players, event);
    const march = this.action.march ?? {
      seat,
      die: null,
      totalSteps: null,
      arrival: null,
      passedDraws: [],
      arrivedDraws: [],
    };
    switch (event.kind) {
      case "diceRolled":
        return { ...march, die: event.die, totalSteps: event.totalSteps };
      case "marchArrived":
      case "capitalHalt": {
        const { tileIndex } = event;
        const interception = event.kind === "marchArrived" ? event.interceptedBy : undefined;
        const interceptedBy =
          interception === undefined
            ? undefined
            : { guohao: state.players[interception.seat].guohao, cardId: interception.cardId };
        return {
          ...march,
          arrival: {
            tileIndex,
            cityName: state.board.at(tileIndex).name,
            walked: event.path.traversed.length,
            capitalHalt: event.kind === "capitalHalt",
            ...(interceptedBy !== undefined && { interceptedBy }),
          },
        };
      }
      case "jinnangDrawn": {
        const { tileIndex, count } = event;
        const draw = { tileIndex, cityName: state.board.at(tileIndex).name, count };
        return event.reason === "cityPassed"
          ? { ...march, passedDraws: [...march.passedDraws, draw] }
          : { ...march, arrivedDraws: [...march.arrivedDraws, draw] };
      }
    }
  }

  private update(action: BroadcastAction): void {
    this.action = action;
    const kind = this.groupKind;
    const turn = kind === "roundStart" ? this.turn + 1 : this.turn;
    const round = this.round;
    if (round === null) throw new Error("播报缺少收到事件的轮次");
    const id = `${round}/${turn}/${kind}`;
    const group = this.groups.find((item) => item.id === id);
    if (group === undefined) {
      this.groups = [...this.groups, { id, round, turn, kind, actions: [action] }].sort(
        (a, b) => b.turn - a.turn || GROUP_ORDER[b.kind] - GROUP_ORDER[a.kind],
      );
      return;
    }
    const actions = group.actions.some((item) => item.id === action.id)
      ? group.actions.map((item) => (item.id === action.id ? action : item))
      : [action, ...group.actions];
    this.groups = this.groups.map((item) => (item === group ? { ...group, actions } : item));
  }

  private publish(): void {
    const keepFrom = this.turn - PREVIOUS_TURNS;
    const keepThrough = this.groupKind === "roundStart" ? this.turn + 1 : this.turn;
    const inWindow = ({ turn }: BroadcastGroup) => turn >= keepFrom && turn <= keepThrough;
    if (!this.groups.every(inWindow)) {
      this.groups = this.groups.filter(inWindow);
    }
    this.store.setState(this.groups, true);
  }
}
