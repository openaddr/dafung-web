import { tileIndexOfProperty, type Board } from "@dafung/core/engine/board";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { formatMoney } from "@dafung/core/engine/money";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { JinnangReactionView } from "@dafung/core/engine/reaction-window";
import { skillById } from "@dafung/core/engine/skills";
import {
  broadcastFact,
  type BroadcastEvent,
  type HistoricalBroadcastEvent,
} from "@dafung/core/engine/broadcast-record";
import type {
  SeatPresentationPlayer,
  SeatPresentationState,
  SeatSnapshot,
} from "@dafung/core/protocol/seat-record";
import { createStore } from "zustand/vanilla";
import type { CityStrike, StrikeResult } from "./city-strike";
import { broadcastResponse, formatBroadcastNotice } from "./broadcast-notice";
import { isCounter, spentCounter } from "./counter-chain";
import { exchangeDiscard, publicDraw, recordHandChanges } from "./hand-draw";
import { collectSkillIncomes, type SkillIncomes } from "./skill-income";
import { marchPlan, recordMarchBonus, type MarchBonus } from "./march-bonuses";
import { marchLanding } from "./march-extract";
import { directLevy, type PublicCardsCue, type SkillPublicCard } from "./public-cards";
import {
  collectCitySettlement,
  createCitySettlementCursor,
  recordMatchNotice,
  recordTreasureTrade,
  tradeCityLevel,
  type CitySettlementReadout,
} from "./city-settlement";
import { treasureExplorationOf, treasureTransfers, type TreasureTrades } from "./treasure-receipts";
import type {
  ArrivalContext,
  CityPurchase,
  MarchLanding,
  PresentationEvent,
  SeatChange,
  TreasureDelivery,
  TreasureExplorationEvent,
} from "./presentation";

type GroupKind = "opening" | "turn" | "roundStart" | "roundEnd";

interface ActionPlayback {
  cues: PresentationEvent[];
  starts: readonly number[];
  trades: TreasureTrades;
  skillIncomes: SkillIncomes;
  changes: SeatChange[];
  previous?: SeatSnapshot | null;
}

const revealCues = new Set<PresentationEvent["kind"]>([
  "handDraw",
  "drawStatus",
  "publicCards",
  "diceRolled",
  "tokenMoved",
  "strikeResult",
  "duelSigns",
  "cashDelta",
  "supplyRain",
  "bankruptCeremony",
  "treasureExploration",
]);

export interface PublicActionGroup {
  readonly id: string;
  readonly kind: GroupKind;
  readonly round: number;
  /** 实际回次。轮首跟随即将开始的首回合，轮末跟随刚结束的末回合。 */
  readonly turn: number;
  readonly seat?: number;
  readonly extra?: true;
  /** 入组时仍待跳摸的公开施计。原行动可能已离开近期回合，公开日志尚未到达。 */
  readonly waitingDraws?: readonly { seq: number; sourceSeat: number; targetSeat: number }[];
  readonly actions: readonly PublicAction[];
}

type PublicActionSource =
  | { kind: "jinnang"; seat: number; cardId: string }
  | { kind: "skill"; seat: number; skillId: string }
  | { kind: "march" | "explore"; seat: number }
  | { kind: "duel" | "trade" | "settlement"; seat: number | null };

export interface PublicMarch {
  /** 回到零防都城时与清榜一同确认的实补量。 */
  readonly capitalRecovery?: number;
  readonly seat: number;
  readonly rollIncome?: string;
  readonly maxed?: true;
  readonly beforeMove: CitySettlementReadout;
  readonly die: number | null;
  readonly totalSteps: number | null;
  readonly bonuses?: readonly MarchBonus[];
  readonly arrival: MarchLanding | null;
}

type ResolvedDuel = Extract<GameEvent, { kind: "duelResolved" }>;

/** 同一轮末可先拼竞赛再拼决胜。只取本次拼点此前的平局，按时间顺序还原退签。 */
export function duelTies(
  groups: readonly PublicActionGroup[],
  turn: number,
  contest: ResolvedDuel["contest"],
) {
  const ties: ResolvedDuel[] = [];
  for (const { actions } of groups)
    for (const { duel } of actions)
      if (duel?.winnerSeat === null && duel.turn === turn && duel.contest === contest)
        ties.push(duel);
  return ties.reverse();
}

export interface PublicAction {
  /** 本行动在本局的首个公开序号。开局简报用负数区分，续批与校准沿用原号。 */
  readonly id: number;
  readonly lastSeq: number;
  readonly source: PublicActionSource;
  /** 原计开窗和活窗归座可读。已关闭的纯历史用本局首个公开行动号 id 关联。 */
  readonly rootSeq?: number;
  /** 只记实际变分的公开分数，牌名与候选不进入行动。 */
  readonly scoring?: readonly {
    seq: number;
    propertyId?: string;
    before: readonly number[];
    after: readonly number[];
  }[];
  /** 只记公开来源、张数与揭晓序号。兵粮跳摸为 null，两堆摸空为 0。 */
  readonly draw?: ReturnType<typeof publicDraw>;
  /** 首攻为 null。只换目标没有补牌回执。 */
  readonly pursuitFrom?: number | null;
  /** 仅休养资格实际变化的第一手，时点沿用这次出牌或发动的公开序号。 */
  readonly restAttack?: number;
  /** 本次公开宣布的目标，火源可以在实扣城池之外。 */
  readonly declaredTargets?: JinnangReactionView["targets"] & { readonly ownerSeat?: number };
  readonly targets?: string;
  readonly receipts: CitySettlementReadout;
  readonly purchase?: CityPurchase;
  readonly verdict?: {
    event: NonNullable<PublicCardsCue["verdict"]>;
    seq: number;
    before: CitySettlementReadout;
    /** 新窗或查阅已经交还本叠时，原判词可先于全局队列游标揭晓。 */
    reading?: AbortSignal;
  };
  readonly strike?: { target: CityStrike; before: CitySettlementReadout; seq: number };
  readonly trade?: {
    payment: TreasureDelivery;
    before: CitySettlementReadout;
    seq: number;
    /** 货款在途时已变卖的实额。清偿回执要等交割与附带收入发完才到。 */
    saleProceeds: number;
  };
  readonly visit?: ArrivalContext & { sellerSeat: number };
  readonly refusedBy?: string;
  /** 公道买卖先升级，挂债后仍属于同一次交涉。 */
  readonly tradeUpgrade?: ReturnType<typeof tradeUpgradeReceipt>;
  readonly bankruptcy?: {
    seat: number;
    returned?: Extract<GameEvent, { kind: "treasureReturnedToDeck" }>;
    creditorSeat: number | null;
    sweptCash: number;
    treasureCount: number;
  };
  readonly levy?: { first: GameEvent; before: CitySettlementReadout; seq: number };
  readonly march: PublicMarch | null;
  readonly exploration: TreasureExplorationEvent | null;
  readonly duel: ResolvedDuel | null;
}

/** 保留原播报读者使用的排版，其他读者直接取宣布时的席号和城格。 */
function actionTargets(
  state: SeatPresentationState,
  declaredTargets: NonNullable<PublicAction["declaredTargets"]>,
) {
  const names =
    declaredTargets.kind === "seat"
      ? declaredTargets.ids.map((seat) => state.players[seat].guohao)
      : declaredTargets.ids.map((tile) => state.board.at(tile).name);
  if (declaredTargets.kind === "city" && declaredTargets.fireWall) {
    const source = state.board.at(declaredTargets.fireWall.sourceTileIndex).name;
    const range = names.length === 0 ? "没有城池受击" : `受击范围 ${names.join("、")}`;
    return { declaredTargets, targets: `${source} · ${range}` };
  }
  return { declaredTargets, ...(names.length > 0 && { targets: names.join("、") }) };
}

function tradeUpgradeReceipt(
  board: Board,
  { propertyId, previous, newLevel }: Extract<GameEvent, { kind: "propertyUpgraded" }>,
) {
  const city = board.at(tileIndexOfProperty(board, propertyId)).name;
  const level = tradeCityLevel(newLevel);
  return {
    previous: previous.level,
    level: newLevel,
    completed: `${city}已升至${level}`,
    retained: `${city}保留${level}`,
  };
}

// 实时区只保留近期回合的在途关联。超出此区的公开记录按所查的实际回合读取。
const LIVE_TURNS = 5;
const GROUP_ORDER: Record<GroupKind, number> = { opening: -1, roundEnd: 2, turn: 1, roundStart: 0 };

export function firstLiveTurn(through: number) {
  return Math.max(1, through - LIVE_TURNS + 1);
}

/** 用牌和珍宝交涉只查近期实际回合，轮首与轮末不单列。 */
export function liveTurnGroups(groups: readonly PublicActionGroup[], turn: number) {
  const first = firstLiveTurn(turn);
  const turns = groups.filter(
    (group) => group.kind === "turn" && group.turn >= first && group.turn <= turn,
  );
  return { first, turns };
}

/** 事件与公开日志可以先后到达。任一方已有当回合记录即可查阅。 */
export function waitingForTurn(
  groups: readonly PublicActionGroup[],
  log: SeatSnapshot["log"],
  turn: number,
) {
  const last = log.at(-1);
  return (
    turn > 0 &&
    (last === undefined || last.turn < turn) &&
    !groups.some((group) => group.turn === turn)
  );
}

/** 轮首授技盖着上一回合号。窗口多取一回合来判明轮界。 */
function logStart(log: SeatSnapshot["log"], turn: number) {
  let start = 0;
  let end = log.length;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (log[mid].turn < turn) start = mid + 1;
    else end = mid;
  }
  return start;
}

function hasTurnStart(log: SeatSnapshot["log"], index: number, turn: number) {
  for (; index < log.length && log[index].turn === turn; index++)
    if (log[index].broadcast?.some((event) => event.kind === "turnStarted")) return true;
  return false;
}

interface CompletedTurns {
  nextTurn: number;
  board: Board;
  players: readonly Pick<SeatPresentationPlayer, "id" | "guohao" | "colorIndex">[];
  start: number;
  end: number;
  lines: SeatSnapshot["log"];
  groups: readonly PublicActionGroup[];
  lastTurn: { turn: number; seat: number; round: number; extra?: true } | null;
  waitingDraws: NonNullable<PublicActionGroup["waitingDraws"]>;
}

/** 同一副本只追加公开行。重连或替换中间行都会换引用，只核对窗口仍需的部分。 */
function reusableTurns(
  prior: CompletedTurns,
  { log, players, turnNumber }: SeatSnapshot,
  board: Board,
  start: number,
  end: number,
) {
  if (prior.nextTurn !== turnNumber && prior.nextTurn !== turnNumber - 1) return false;
  if (prior.board !== board || prior.players.length !== players.length) return false;
  if (prior.start > start || prior.end <= start || prior.end > end) return false;
  if (prior.nextTurn === turnNumber) {
    if (prior.end !== end) return false;
  } else if (!hasTurnStart(log, prior.end, prior.nextTurn)) return false;
  // 窗口外的兵粮寸断仍可能在较晚的组中待跳摸。滑窗时有此关联就从新边界重算。
  if (
    start !== prior.start &&
    (prior.waitingDraws.length || prior.groups.some((g) => g.waitingDraws))
  )
    return false;
  return (
    prior.players.every(
      ({ id, guohao, colorIndex }, seat) =>
        id === players[seat].id &&
        guohao === players[seat].guohao &&
        colorIndex === players[seat].colorIndex,
    ) && prior.lines.every((line, i) => prior.start + i < start || line === log[prior.start + i])
  );
}

/** 一段按席公开事实的归组游标。实时批和按需读取的历史共用因果边界。 */
class PublicActionCursor {
  private round: number | null = null;
  turn = 0;
  private groupKind: GroupKind = "turn";
  groups: readonly PublicActionGroup[] = [];
  private action: PublicAction | null = null;
  private seq = -1;
  private lastTurn: CompletedTurns["lastTurn"] = null;
  private preparingMarch = false;
  private marchBonuses: MarchBonus[] = [];
  private city = createCitySettlementCursor();
  private previousEvent: BroadcastEvent | undefined;
  private waitingDraws: CompletedTurns["waitingDraws"] = [];
  private completed: CompletedTurns | null = null;

  read(
    snapshot: SeatSnapshot,
    board: Board,
    through: number,
    first: number,
    previous?: PublicActionCursor | null,
  ) {
    const { log } = snapshot;
    const start = logStart(log, first - 1);
    // 只有实时校准保存已结束回合。单次查阅和断档仍按所给范围整段读取。
    if (previous !== undefined && through > 1 && log.length === snapshot.logCount)
      this.readCompleted(snapshot, board, start, first, previous);
    const from = this.completed === null ? start : this.completed.end;
    this.readLines(snapshot, board, from, logStart(log, through + 1), first);
    const pending = snapshot.pendingReaction;
    if (
      through === snapshot.turnNumber &&
      log.length === snapshot.logCount &&
      pending?.view.kind === "jinnang"
    )
      this.openCounter(pending.view, pending.seq);
    this.turn = through;
    this.retainPlayback(previous);
    this.trim(through === snapshot.turnNumber, first);
  }

  /** 当回合整段重读，交割和实收可跨行。以回合开始为界，城池、行军等游标由 moveTo 重置。 */
  private readCompleted(
    snapshot: SeatSnapshot,
    board: Board,
    start: number,
    first: number,
    previous: PublicActionCursor | null,
  ) {
    const { log, players, turnNumber } = snapshot;
    const end = logStart(log, turnNumber);
    if (end === start || !hasTurnStart(log, end, turnNumber)) return;

    let index = start;
    const prior = previous && previous.turn <= turnNumber ? previous.completed : null;
    if (prior && reusableTurns(prior, snapshot, board, start, end)) {
      this.completed = prior;
      this.lastTurn = prior.lastTurn;
      this.waitingDraws = prior.waitingDraws;
      index = prior.end;
      if (index === end) return;
    }

    this.readLines(snapshot, board, index, end, first);
    this.retainPlayback(previous);
    this.trim(true, first);
    this.completed = {
      nextTurn: turnNumber,
      board,
      players: players.map(({ id, guohao, colorIndex }) => ({ id, guohao, colorIndex })),
      start,
      end,
      lines: log.slice(start, end),
      groups: this.groups,
      lastTurn: this.lastTurn,
      waitingDraws: this.waitingDraws,
    };
    this.groups = [];
  }

  private readLines(
    { log, gameId, players }: SeatSnapshot,
    board: Board,
    index: number,
    end: number,
    first: number,
  ) {
    const events: HistoricalBroadcastEvent[] = [];
    for (; index < end; index++) {
      const { round, turn, category, player, brief, broadcast } = log[index];
      if (category === "setup" && first === 1) {
        const seat = player === null ? null : players.findIndex(({ guohao }) => guohao === player);
        if (seat === -1) throw new Error(`开局记录缺少座位 ${player}`);
        this.round = round;
        this.groupKind = "opening";
        const notice = {
          kind: "notice",
          seat,
          text: brief,
          title: brief,
          id: index,
          turn: 0,
        } as const;
        this.update({
          ...this.createAction({ kind: "settlement", seat }),
          id: -index - 1,
          receipts: [notice],
        });
      }
      if (broadcast !== undefined) {
        for (const record of broadcast) {
          events.push({ ...record, round, turn });
        }
      }
    }
    this.closeAction();
    this.fold({ gameId, players, board }, { kind: "history", events });
  }

  fold(
    state: SeatPresentationState,
    batch:
      | { kind: "live"; events: readonly GameEvent[]; playback?: ActionPlayback }
      | { kind: "history"; events: readonly HistoricalBroadcastEvent[]; playback?: never },
    results: readonly StrikeResult[] = [],
  ): void {
    const { events, playback } = batch;
    // 实时行动复用整批提取结果。历史和中止没有演出，按公开事件配对。
    let trades: TreasureTrades;
    let skillIncomes: SkillIncomes;
    if (playback) {
      trades = playback.trades;
      skillIncomes = playback.skillIncomes;
    } else {
      const transfers = treasureTransfers(events);
      trades = transfers.trades;
      skillIncomes = collectSkillIncomes(state, events, transfers);
    }
    // 买家先得宝、再触发招财进宝，最后收到成交回执。以同一次得宝为起点，保留此前的升级和变卖。
    const tradedTreasures = new Set(trades.values());
    const deliveries = new Map<TreasureRecord, { before: CitySettlementReadout; seq: number }>();
    const recordHand =
      playback && recordHandChanges(playback.previous, playback.changes, batch.events);
    let contest = playback?.previous?.trendContest;
    let nextResult = 0;
    let response: Extract<PresentationEvent, { kind: "publicCards" }> | undefined;
    let spent: ReturnType<typeof spentCounter>;
    let dismantle: Extract<PresentationEvent, { kind: "publicCards" }> | undefined;
    let exchangeCard: SkillPublicCard | undefined;
    for (const [i, raw] of events.entries()) {
      let event = raw;
      const first = playback && playback.cues[playback.starts[i]];
      const strike = results[nextResult]?.eventIndex === i ? results[nextResult++].strike : null;
      if (batch.kind === "live") {
        if (event.kind === "reactionOpened" && event.view.kind === "jinnang")
          this.openCounter(event.view, event.seq);
        if (event.kind === "reactionAnswered" && event.spentCards)
          spent = spentCounter(event.spentCards);
        if (event.kind === "jinnangAnnounced" && event.reaction && isCounter(event.cardId)) {
          if (!spent || event.seat !== spent.seat || event.cardId !== spent.cardId)
            throw new Error("识破宣布与收窗实扣不符");
          spent = undefined;
        }
        if (event.kind === "trendContestChanged") {
          const prior = contest;
          contest = event.contest;
          if (
            contest?.phase === "active" &&
            prior?.startRound === contest.startRound &&
            this.action
          ) {
            // 收窗的实扣与随后公开的反应牌同拍，未采用的应答没有变分事件。
            const cause = events[i - 1];
            const step = {
              seq: cause.kind === "reactionAnswered" ? this.seq + 1 : this.seq,
              ...(cause.kind === "propertyDamaged" && { propertyId: cause.propertyId }),
              before: prior.scores,
              after: contest.scores,
            };
            this.update({ ...this.action, scoring: [...(this.action.scoring ?? []), step] });
          }
          continue;
        }
        // 应答意图没有公开行号。识破实扣接下一次出牌宣布，拦检实扣由落点自身交付。
        if (recordHand) recordHand(i, this.seq + 1, first);
        if (
          (event.kind === "jinnangAnnounced" ||
            event.kind === "reactionAnswered" ||
            event.kind === "jinnangRestored") &&
          first?.kind === "publicCards" &&
          first.table.kind === "jinnang" &&
          first.table.dismantle
        )
          dismantle = first;
        if (
          event.kind === "reactionAnswered" &&
          event.spentCards?.length &&
          first?.kind === "publicCards" &&
          first.enter === "response"
        )
          response = first;
        // 本席演出可读实际牌位。公开行动与归座只消费相同的公开投影。
        const fact = broadcastFact(batch.events[i]);
        if (fact === null) continue;
        this.seq++;
        // 未删减的事件保留与在途交割、判词的对象关联。
        if (fact !== raw) event = { ...fact, seq: this.seq };
      } else {
        this.seq = batch.events[i].seq;
      }
      this.moveTo(event);
      // 权威在「攻」宣布前、火攻发动后公布首次进攻。连续出手和到期旧火没有资格变化。
      const adjacent =
        event.kind === "jinnangAnnounced"
          ? events[i - 1]
          : event.kind === "skillActivated" && event.skillKind === "fireBlast"
            ? events[i + 1]
            : undefined;
      const restAttack =
        adjacent?.kind === "trendChanged" ? adjacent.trend?.restAttackers?.at(-1) : undefined;
      // 回合摸牌与轮末休养单列。领奖、制衡和补牌都接回本次行动，洗回不另起一笔。
      const draw = publicDraw(event, this.seq, this.action);
      if (draw?.origin === "turn" || draw?.origin === "trend-rest")
        this.openAction({ kind: "settlement", seat: event.seat });
      else this.routeAction(state, event);
      collectCitySettlement(this.city, state, event, this.previousEvent);

      if (event.kind === "treasureGained" && tradedTreasures.has(event.treasure)) {
        // 从交割开始旁观时没有此前的造访。得宝和它触发的实收都属于这笔成交。
        let before: CitySettlementReadout = [];
        if (this.action?.source.kind === "trade") before = this.action.receipts;
        else this.openAction({ kind: "trade", seat: eventSeat(state.players, event) });
        deliveries.set(event.treasure, { before, seq: this.seq });
      }
      let trade: PublicAction["trade"];
      if (event.kind === "treasureTraded") {
        const treasure = trades.get(event)!;
        const { before, seq } = deliveries.get(treasure)!;
        trade = { payment: event, before, seq, saleProceeds: this.city.saleProceeds };
        recordTreasureTrade(this.city, event, treasure);
      }
      const march = this.readMarch(state, event, playback, i);
      this.previousEvent = event;
      const notice =
        march !== null && event.kind === "marchArrived"
          ? null
          : formatBroadcastNotice(
              state,
              event,
              event.kind === "cashChanged" ? skillIncomes.get(event) : undefined,
            );
      if (notice !== null)
        recordMatchNotice(
          this.city,
          event.turn,
          { ...notice, seq: this.seq },
          broadcastResponse(state, event),
        );
      let exploration: TreasureExplorationEvent | null = null;
      if (event.kind === "treasureExplored") {
        if (playback) {
          if (first?.kind !== "treasureExploration") throw new Error("探宝行动缺少当次判词");
          exploration = first;
        } else exploration = treasureExplorationOf(state, event);
      }
      const duel = event.kind === "duelResolved" ? event : null;
      const receipts = this.city.readout;
      if (
        event.kind === "trendChanged" ||
        march !== null ||
        exploration !== null ||
        duel !== null ||
        (receipts !== null && receipts !== this.action?.receipts)
      ) {
        const action = this.action ?? this.createAction({ kind: "settlement", seat: event.seat });
        if (playback && draw?.origin === "exchange") {
          const discarded = exchangeDiscard(action);
          if (!discarded || exchangeCard?.root.seat !== draw.seat)
            throw new Error("制衡换入与本次弃牌不符");
          exchangeCard.exchange = { discarded, draw };
          exchangeCard = undefined;
        }
        const verdict =
          (event.kind === "jinnangVoided" && event.result.kind === "whole") ||
          event.kind === "jinnangRestored"
            ? event
            : undefined;
        const card =
          verdict &&
          playback?.cues.find((cue) => cue.kind === "publicCards" && cue.verdict === verdict);
        this.update({
          ...action,
          ...(restAttack !== undefined && { restAttack }),
          ...(event.kind === "trendChanged" && { pursuitFrom: event.pursuitFrom }),
          ...(draw && { draw }),
          ...(action.source.kind === "trade" && this.city.visit && { visit: this.city.visit }),
          ...(event.kind === "treasureTradeSkipped" && {
            refusedBy: state.players[eventSeat(state.players, event)].guohao,
          }),
          ...(event.kind === "propertyUpgraded" &&
            action.source.kind === "trade" && {
              tradeUpgrade: tradeUpgradeReceipt(state.board, event),
            }),
          ...(event.kind === "playerBankrupt" && {
            bankruptcy: {
              seat: eventSeat(state.players, event),
              creditorSeat: event.creditorSeat,
              sweptCash: event.sweptCash,
              treasureCount: event.treasureCount,
            },
          }),
          ...(event.kind === "treasureReturnedToDeck" &&
            action.bankruptcy && {
              bankruptcy: { ...action.bankruptcy, returned: event },
            }),
          ...(event.kind === "propertyBought" &&
            first?.kind === "sealStamped" && {
              purchase: first.purchase,
            }),
          ...(verdict && {
            verdict: {
              event: verdict,
              seq: this.seq,
              before: action.receipts,
              ...(card?.kind === "publicCards" && { reading: card.reading?.signal }),
            },
          }),
          ...(strike !== null && {
            strike: { target: strike, before: action.receipts, seq: this.seq },
          }),
          ...(trade && { trade }),
          ...(event.kind === "cashChanged" &&
            event.reason === "levyAll" &&
            event.delta <= 0 &&
            !action.levy && {
              levy: { first: event, before: action.receipts, seq: this.seq },
            }),
          ...(receipts !== null && { receipts }),
          ...(march !== null && { march }),
          ...(exploration !== null && { exploration }),
          ...(duel !== null && { duel }),
        });
      }
      if (playback) {
        const { cues, starts, changes } = playback;
        const reveal = (cue: PresentationEvent) => {
          const action = this.action;
          if (cue.kind === "publicCards" && cue.table.kind === "jinnang" && directLevy(cue.table))
            cue.table.levyActionId = action!.id;
          if (
            action?.rootSeq !== undefined &&
            cue.kind === "publicCards" &&
            cue.table.kind === "jinnang" &&
            (cue.gameId !== state.gameId || cue.table.rootSeq !== action.rootSeq)
          )
            throw new Error("识破亮牌与原计窗号不符");
          // 同一回执先走完余段，再随亮牌揭晓拦停和张数。起步时只交付前一项公开事实。
          const approaching =
            cue.kind === "tokenMoved" && event.kind === "marchArrived" && event.interceptedBy;
          cue.progress = {
            round: event.round,
            turn: event.turn,
            // 旧火按施火者结算，收尾自动发生，没有席位接手行动。
            seat:
              cue.kind === "strikeResult"
                ? cue.loss?.origin === "burning"
                  ? null
                  : cue.strike.seat
                : action
                  ? action.source.seat
                  : event.seat,
            seq: approaching ? this.seq - 1 : this.seq,
            actionId: action === null ? this.seq : action.id,
            marching: action?.source.kind === "march",
          };
        };
        if (response && event.kind === "jinnangAnnounced" && event.reaction) {
          reveal(response);
          response = undefined;
        }
        // 弃牌跟随生效牌面揭晓，不能等下一次亮牌才扣目标的锦囊张数。
        if (dismantle && event.kind === "dismantleResolved") {
          reveal(dismantle);
          dismantle = undefined;
        }
        // 同批收到横征实收时，汇总款已按实扣前余额遮住变化（含处变不惊、未含渔翁得利）。
        // 对齐时不能再扣回同一张牌的技能。只有宣布、尚在待答时仍单独揭晓处变不惊。
        if (
          event.kind === "cashChanged" &&
          event.reason === "levyAll" &&
          event.delta > 0 &&
          this.action
        ) {
          for (let j = changes.length - 1; j >= 0 && changes[j].seq >= this.action.id; j--)
            if (changes[j].cash !== 0) changes.splice(j, 1);
        }
        // 领奖可能在签面退场前就已收到。珍宝整组跟随首件的得印，技能收入另按逐件回执归账。
        if (event.kind === "contestPrizeGranted" && event.prize.kind === "treasure") {
          if (first?.kind !== "sealStamped") throw new Error("竞赛珍宝缺少得印");
          changes.push({
            seq: this.seq,
            seat: event.prize.seat,
            cash: 0,
            prize: { turn: event.turn, treasures: event.prize.treasures },
          });
          reveal(first);
        }
        // 仅剩银两时，自动领奖与竞赛拼点同批。判词前不能从余额看出胜者。
        if (
          event.kind === "cashChanged" &&
          (event.reason === "skill" || event.reason === "contest-prize")
        ) {
          const skill = skillIncomes.get(event)?.cue;
          if (skill) skill.cashSeq = this.seq;
          changes.push({
            seq: this.seq,
            seat: eventSeat(state.players, event),
            cash: event.delta,
            ...(skill && skill.source?.kind === "city" && { passed: skill }),
          });
        }
        const end = i + 1 === starts.length ? cues.length : starts[i + 1];
        for (let j = starts[i]; j < end; j++) {
          const cue = cues[j];
          if (
            event.kind === "skillActivated" &&
            event.skillKind === "exchange" &&
            cue.kind === "publicCards" &&
            cue.table.kind === "skill"
          )
            exchangeCard = cue.table;
          if (cue.kind === "sealStamped" && cue.purchase) {
            changes.push({
              seq: this.seq,
              seat: eventSeat(state.players, event),
              purchase: cue.purchase,
              cash: 0,
            });
          } else if (!revealCues.has(cue.kind)) continue;
          reveal(cue);
        }
      }
      if (event.kind === "jinnangInflicted")
        this.waitingDraws = [
          ...this.waitingDraws,
          {
            seq: this.seq,
            sourceSeat: eventSeat(state.players, event),
            targetSeat: event.targetSeat,
          },
        ];
      if (event.kind === "turnDrawSkipped" || event.kind === "playerBankrupt")
        this.waitingDraws = this.waitingDraws.filter(({ targetSeat }) => targetSeat !== event.seat);
      if (event.kind === "duelResolved") this.closeAction();
    }
    if (exchangeCard) throw new Error("制衡缺少本席换牌回执");
  }

  private closeAction(): void {
    this.action = null;
    this.preparingMarch = false;
    this.city.readout = null;
    this.city.paymentIndex = undefined;
    this.city.saleProceeds = 0;
    this.previousEvent = undefined;
  }

  private moveTo(event: BroadcastEvent): void {
    if (event.turn > this.turn) {
      this.closeAction();
      this.marchBonuses = [];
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

  private createAction(source: PublicActionSource): PublicAction {
    return {
      id: this.seq,
      lastSeq: this.seq,
      source,
      receipts: [],
      march: null,
      exploration: null,
      duel: null,
    };
  }

  private openAction(source: PublicActionSource): void {
    this.closeAction();
    this.action = this.createAction(source);
  }

  private openCounter(view: JinnangReactionView, seq: number) {
    const action = this.action;
    if (action?.source.kind !== "jinnang") return;
    const rootSeq = view.counter === undefined ? seq : view.counter.rootSeq;
    if (action.rootSeq === rootSeq) return;
    if (action.rootSeq !== undefined) throw new Error("识破续窗与原计窗号不符");
    this.update({ ...action, rootSeq });
  }

  private routeAction(state: SeatPresentationState, event: BroadcastEvent): void {
    const current = this.action?.source.kind;
    const seat = () => eventSeat(state.players, event);
    switch (event.kind) {
      case "turnStarted": {
        const actor = seat();
        const { round, turn } = event;
        const extra = this.lastTurn?.round === round && this.lastTurn.seat === actor;
        this.lastTurn = { round, turn, seat: actor, ...(extra && { extra: true }) };
        break;
      }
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
          const targets: PublicAction["declaredTargets"] =
            event.targetTiles === undefined
              ? { kind: "seat", ids: event.targetSeats }
              : {
                  kind: "city",
                  ids: event.targetTiles,
                  ...(event.fireWall
                    ? { fireWall: event.fireWall }
                    : { ownerSeat: event.targetSeats[0] }),
                };
          this.action = { ...this.action!, ...actionTargets(state, targets) };
        } else if (current !== "jinnang" && current !== "march" && current !== "duel") {
          // 决胜加点在决胜判词之前公布。寻宝加点则仍属于原锦囊。
          this.openAction({ kind: "duel", seat: null });
        }
        break;
      case "contestPrizeGranted":
        this.openAction({ kind: "settlement", seat: seat() });
        break;
      case "skillActivated":
        this.openAction({ kind: "skill", seat: seat(), skillId: event.skillId });
        if (event.skillKind === "fireBlast")
          this.action = {
            ...this.action!,
            ...actionTargets(state, { kind: "city", ids: [event.targetTileIndex] }),
          };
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
      case "propertyDamaged":
        // 收尾首笔旧火可能直接攻陷。变分紧随实扣，先登记行动，交割后再列城况。
        if (this.action === null)
          this.openAction({
            kind: "settlement",
            seat: event.origin === "burning" ? null : event.sourceSeat,
          });
        break;
      case "propertyUpgraded":
        if (current !== "trade") this.openAction({ kind: "settlement", seat: seat() });
        break;
      case "treasureReserved":
        if (current !== "trade") this.openAction({ kind: "trade", seat: null });
        break;
      case "playerBankrupt":
        if (current !== "trade") this.openAction({ kind: "settlement", seat: seat() });
        break;
      case "treasureTraded":
        if (current !== "trade") this.openAction({ kind: "trade", seat: event.buyerSeat });
        else if (this.action !== null && this.action.source.seat === null) {
          this.action = { ...this.action, source: { kind: "trade", seat: event.buyerSeat } };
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
      case "turnEnded":
        this.closeAction();
        break;
    }
  }

  private readMarch(
    state: SeatPresentationState,
    event: BroadcastEvent,
    playback: ActionPlayback | undefined,
    index: number,
  ): PublicMarch | null {
    // 有演出时，归座前打出的急行令已经随原骰定格。仅无演出的记录逐项重建加步。
    if (!playback) recordMarchBonus(this.marchBonuses, event, state.players);
    const current = this.action?.march;
    if (
      current?.arrival &&
      event.kind === "propertyDefenseRestored" &&
      event.damageRanking?.length === 0 &&
      current.seat === event.seat &&
      state.board.at(current.arrival.tileIndex).propertyId === event.propertyId
    )
      return { ...current, capitalRecovery: event.delta };
    if (current && event.kind === "propertyRejected" && event.reason === "maxed")
      return { ...current, maxed: true };
    // 掷骰后先派实收、再派触发。多个持有人各认自己的实收，共用当次掷骰者。
    const paid = this.previousEvent;
    if (
      current &&
      event.kind === "skillFired" &&
      event.moment === "DieRolled" &&
      paid?.kind === "cashChanged" &&
      paid.reason === "skill" &&
      paid.seat === event.seat &&
      paid.delta > 0
    ) {
      const recipient = state.players[eventSeat(state.players, event)].guohao;
      const reward = `${recipient}${skillById(event.skillId).name} +${formatMoney(paid.delta)}`;
      const rollIncome = current.rollIncome
        ? `${current.rollIncome}、${reward}`
        : `${state.players[current.seat].guohao}掷 ${current.die} · ${reward}`;
      return { ...current, rollIncome };
    }
    if (
      event.kind !== "diceRolled" &&
      event.kind !== "marchArrived" &&
      event.kind !== "capitalHalt"
    )
      return null;
    if (this.action?.source.kind !== "march") return null;
    const seat = eventSeat(state.players, event);
    const march = this.action.march ?? {
      seat,
      beforeMove: this.action.receipts,
      die: null,
      totalSteps: null,
      arrival: null,
    };
    switch (event.kind) {
      case "diceRolled": {
        const bonuses = this.marchBonuses;
        this.marchBonuses = [];
        if (!playback) return { ...march, ...marchPlan(event, bonuses) };
        const cue = playback.cues[playback.starts[index]];
        if (cue?.kind !== "diceRolled" || !cue.march) throw new Error("行军行动缺少当次掷骰");
        return { ...march, ...marchPlan(cue.march, cue.march.bonuses) };
      }
      case "marchArrived":
      case "capitalHalt":
        return { ...march, arrival: marchLanding(state, event).arrival };
    }
  }

  private update(action: PublicAction): void {
    action = { ...action, lastSeq: this.seq };
    this.action = action;
    const kind = this.groupKind;
    const turn = kind === "roundStart" ? this.turn + 1 : this.turn;
    const round = this.round;
    if (round === null) throw new Error("公开行动缺少事件轮次");
    const id = `${round}/${turn}/${kind}`;
    const group = this.groups.find((item) => item.id === id);
    const owner = kind === "turn" && this.lastTurn?.turn === turn ? this.lastTurn : null;
    if (group === undefined) {
      const waiting = this.waitingDraws.length ? { waitingDraws: this.waitingDraws } : {};
      this.groups = [
        ...this.groups,
        { id, round, turn, kind, ...owner, ...waiting, actions: [action] },
      ].sort((a, b) => b.turn - a.turn || GROUP_ORDER[b.kind] - GROUP_ORDER[a.kind]);
      return;
    }
    const actions = group.actions.some((item) => item.id === action.id)
      ? group.actions.map((item) => (item.id === action.id ? action : item))
      : [action, ...group.actions];
    this.groups = this.groups.map((item) =>
      item === group ? { ...group, ...owner, actions } : item,
    );
  }

  trim(includeRoundStart = true, first = firstLiveTurn(this.turn)) {
    const keepFrom = first === 1 ? 0 : first;
    const keepThrough =
      includeRoundStart && this.groupKind === "roundStart" ? this.turn + 1 : this.turn;
    const inWindow = ({ turn }: PublicActionGroup) => turn >= keepFrom && turn <= keepThrough;
    if (!this.groups.every(inWindow)) this.groups = this.groups.filter(inWindow);
  }

  /** 事件先到、摘要随后时，演出引用仍指向在途的命中和铜钱。 */
  private retainPlayback(previous: PublicActionCursor | null | undefined) {
    if (previous) this.mergePlayback(previous.groups);
    // 已复用的组保留原在途引用。轮首属于即将开始的回合，排在本回合行动之后。
    if (this.completed) this.groups = [...this.groups, ...this.completed.groups];
  }

  private mergePlayback(previous: readonly PublicActionGroup[]) {
    const live = new Map(
      previous.flatMap((group) => group.actions.map((action) => [action.id, action] as const)),
    );
    this.groups = this.groups.map((group) => ({
      ...group,
      actions: group.actions.map((action) => {
        const prior = live.get(action.id);
        if (!prior) return action;
        const merged = {
          ...action,
          ...(prior.rootSeq !== undefined && { rootSeq: prior.rootSeq }),
          ...(prior.restAttack !== undefined && { restAttack: prior.restAttack }),
          ...(prior.strike && { strike: prior.strike }),
          ...(prior.scoring && { scoring: prior.scoring }),
          ...(prior.verdict && { verdict: prior.verdict }),
          ...(prior.levy && { levy: prior.levy }),
          ...(prior.trade && { trade: prior.trade }),
          ...(prior.purchase && { purchase: prior.purchase }),
          ...(prior.exploration && { exploration: prior.exploration }),
          ...(prior.duel && { duel: prior.duel }),
        };
        if (this.action === action) this.action = merged;
        return merged;
      }),
    }));
  }
}

/** 按指定实际回合读取公开日志，首回合带开局，最新回合带已公开的下轮轮首。读取不推进演出。 */
export function readPublicActions(
  snapshot: SeatSnapshot,
  board: Board,
  firstTurn: number,
  through = snapshot.turnNumber,
): readonly PublicActionGroup[] {
  const window = new PublicActionCursor();
  window.read(snapshot, board, through, firstTurn);
  if (through < snapshot.turnNumber) {
    const turns = new Set(
      window.groups.filter(({ kind }) => kind === "turn").map(({ turn }) => turn),
    );
    for (let turn = firstTurn; turn <= through; turn++) {
      if (!turns.has(turn)) throw new Error(`公开记录缺少第 ${turn} 回合`);
    }
    if (firstTurn === 1 && !window.groups.some(({ kind }) => kind === "opening"))
      throw new Error("公开记录缺少开局简报");
  }
  return window.groups;
}

/** 收尾结算与轮界也归入对应的实际回合。逐击回查按本局公开序号还原发生顺序。 */
export function actionsInTurn(groups: readonly PublicActionGroup[], turn: number) {
  return groups
    .filter((group) => group.turn === turn)
    .flatMap((group) => group.actions)
    .sort((a, b) => a.id - b.id);
}

/** 新事件立即续写当前行动，摘要按公开记录恢复同局游标。更早的组由查阅者按需读取。 */
export class PublicActions {
  readonly store = createStore<readonly PublicActionGroup[]>(() => []);
  private gameId: string | null = null;
  private window = new PublicActionCursor();

  clear(): void {
    this.gameId = null;
    this.window = new PublicActionCursor();
    this.store.setState([], true);
  }

  calibrate(snapshot: SeatSnapshot, board: Board): void {
    const next = new PublicActionCursor();
    next.read(
      snapshot,
      board,
      snapshot.turnNumber,
      firstLiveTurn(snapshot.turnNumber),
      snapshot.gameId === this.gameId ? this.window : null,
    );
    this.gameId = snapshot.gameId;
    this.window = next;
    this.store.setState(next.groups, true);
  }

  accept(
    state: SeatPresentationState,
    events: readonly GameEvent[],
    results: readonly StrikeResult[] = [],
    playback?: ActionPlayback,
  ): void {
    if (this.gameId !== state.gameId) {
      this.gameId = state.gameId;
      this.window = new PublicActionCursor();
    }
    this.window.fold(state, { kind: "live", events, playback }, results);
    this.window.trim();
    this.store.setState(this.window.groups, true);
  }
}
