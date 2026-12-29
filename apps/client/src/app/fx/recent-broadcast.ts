import { tileIndexOfProperty, type Board } from "@dafung/core/engine/board";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { formatMoney } from "@dafung/core/engine/money";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import { skillById } from "@dafung/core/engine/skills";
import {
  broadcastFact,
  type BroadcastEvent,
  type HistoricalBroadcastEvent,
} from "@dafung/core/engine/broadcast-record";
import type { SeatPresentationState, SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { WarReportEntry } from "@dafung/core/protocol/seat-queries";
import { createStore } from "zustand/vanilla";
import {
  strikeFrames,
  strikeRevealed,
  type CityStrike,
  type StrikeResult,
  type StrikePlayback,
} from "./city-strike";
import { broadcastResponse, formatBroadcastNotice } from "./broadcast-notice";
import { publicDraw, pursuitPending, recordHandChanges } from "./hand-draw";
import { recordMarchBonus, type MarchBonus } from "./march-bonuses";
import { marchLanding } from "./march-extract";
import type { PublicCardsCue } from "./public-cards";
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
  ActionProgress,
  ArrivalContext,
  CityPurchase,
  MarchArrival,
  PresentationEvent,
  SeatChange,
  TreasureDelivery,
  TreasureExplorationEvent,
} from "./presentation";

type GroupKind = "opening" | "turn" | "roundStart" | "roundEnd";

interface BroadcastPlayback {
  cues: PresentationEvent[];
  starts: readonly number[];
  trades: TreasureTrades;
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

export interface BroadcastGroup {
  readonly id: string;
  readonly kind: GroupKind;
  readonly round: number;
  /** 实际回次。轮首跟随即将开始的首回合，轮末跟随刚结束的末回合。 */
  readonly turn: number;
  readonly seat?: number;
  readonly extra?: true;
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
  /** 回到零防都城时与清榜一同确认的实补量。 */
  readonly capitalRecovery?: number;
  readonly seat: number;
  readonly rollIncome?: string;
  readonly maxed?: true;
  readonly beforeMove: CitySettlementReadout;
  readonly die: number | null;
  readonly totalSteps: number | null;
  readonly bonuses?: readonly MarchBonus[];
  readonly arrival: BroadcastMarchArrival | null;
}

type ResolvedDuel = Extract<GameEvent, { kind: "duelResolved" }>;

/** 同一轮末可先拼竞赛再拼决胜。只取本次拼点此前的平局，按时间顺序还原退签。 */
export function duelTies(
  groups: readonly BroadcastGroup[],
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

export interface BroadcastAction {
  readonly id: number;
  readonly lastSeq: number;
  readonly source: BroadcastActionSource;
  /** 只记实际变分的公开分数，牌名与候选不进入行动。 */
  readonly scoring?: readonly {
    seq: number;
    propertyId?: string;
    before: readonly number[];
    after: readonly number[];
  }[];
  /** 只保留实际摸牌和活动补牌的公开结果，绝不携带本席的牌面和牌位。 */
  readonly draw?: ReturnType<typeof publicDraw>;
  /** 首攻为 null。只换目标没有补牌回执。 */
  readonly pursuitFrom?: number | null;
  readonly targets?: string;
  readonly receipts: CitySettlementReadout;
  readonly purchase?: CityPurchase;
  readonly verdict?: {
    event: NonNullable<PublicCardsCue["verdict"]>;
    seq: number;
    before: CitySettlementReadout;
  };
  readonly strike?: { target: CityStrike; before: CitySettlementReadout; seq: number };
  readonly trade?: { payment: TreasureDelivery; before: CitySettlementReadout; seq: number };
  readonly visit?: ArrivalContext & { sellerSeat: number };
  readonly refusedBy?: string;
  /** 公道买卖先升级，挂债后仍属于同一次交涉。 */
  readonly tradeUpgrade?: ReturnType<typeof tradeUpgradeReceipt>;
  readonly bankruptcy?: {
    seat: number;
    returned?: TreasureRecord;
    title: string;
    secondary?: string;
    creditorSeat: number | null;
    sweptCash: number;
  };
  readonly levy?: { first: GameEvent; before: CitySettlementReadout; seq: number };
  readonly march: BroadcastMarch | null;
  readonly exploration: TreasureExplorationEvent | null;
  readonly duel: ResolvedDuel | null;
}

/** 整批已收录，右栏只列队列已开始播放的行动。实扣与到账仍按各自回执分拍揭晓。 */
export function visibleBroadcast(
  groups: readonly BroadcastGroup[],
  progress: ActionProgress | null,
) {
  if (!progress) return groups;
  return groups.flatMap((group) => {
    const actions = group.actions.filter((action) => action.id <= progress.actionId);
    if (!actions.length) return [];
    return actions.length === group.actions.length ? group : { ...group, actions };
  });
}

/** 战报的一行有时同时交代扣防、攻陷和接手人，等该行涉及的城都揭晓。
 * 后续分奖简报可没有新的公开事件，沿同一行动等到实际归账。 */
export function visibleWarReport(
  entries: WarReportEntry[],
  log: SeatSnapshot["log"],
  groups: readonly BroadcastGroup[],
  playback: StrikePlayback,
  progress: ActionProgress | null,
) {
  if (progress) {
    // 战报可在演出中保持打开。同行结论可能晚于首个公开事件，由下方逐城、逐笔控制。
    const action = groups
      .flatMap((group) => group.actions)
      .find((row) => row.id === progress.actionId);
    // 识破各环与原计、拦停与掷骰各自共用行动号。战报要等对应的牌亮出。
    const through =
      action &&
      !action.march?.arrival?.interceptedBy &&
      !(action.verdict && action.verdict.seq > progress.seq)
        ? Math.max(progress.seq, action.lastSeq)
        : progress.seq;
    entries = entries.filter(({ offset }) => {
      const { round, turn, broadcast } = log[offset];
      return (
        round <= progress.round &&
        turn <= progress.turn &&
        (!broadcast || broadcast[0].seq <= through)
      );
    });
  }
  if (!playback.pending.length) return entries;
  const hidden = new Set<number>();
  const revealedCities = new Set<number>();
  const pendingTrades = new Set(
    playback.pending.filter((row) => row.kind === "treasureTraded").map((row) => row.turn),
  );
  for (const group of groups) {
    for (const action of group.actions) {
      const visible = visibleStrikeAction(action, playback);
      if (visible === action) continue;
      const cities = action.receipts.filter((row) => row.kind === "city");
      if (
        action.strike &&
        cities.length &&
        visible.receipts.filter((row) => row.kind === "city").length === cities.length
      )
        revealedCities.add(action.strike.seq);
      const start = action.strike?.seq ?? action.levy?.seq ?? action.trade?.seq ?? action.id;
      for (let seq = start; seq <= action.lastSeq; seq++) hidden.add(seq);
    }
  }
  if (!hidden.size && !pendingTrades.size) return entries;
  let pendingTurn: number | null = null;
  return entries.filter(({ offset }) => {
    const { broadcast, turn, amount, category } = log[offset];
    // 每个实际回合只落格一次。交割后的双向记账可无公开事件，也可能挂着
    // 回合结束，两行都等卖家实收。落格时已公开的交易选项不带金额。
    if (category === "trade" && pendingTrades.has(turn) && amount !== undefined) return false;
    if (broadcast) {
      const last = broadcast.at(-1)!;
      pendingTurn = last.kind === "cashChanged" && hidden.has(last.seq) ? turn : null;
      // 收付记录可挂在主判词所在行，主判词与首条城况一起揭晓。
      return (
        broadcast.some(({ seq }) => revealedCities.has(seq)) ||
        !broadcast.some(({ seq }) => hidden.has(seq))
      );
    }
    return pendingTurn !== turn || amount === undefined;
  });
}

/** 折叠时保留整项回执。摘要和已打开的明细随实际命中、归账揭晓。 */
export function visibleStrikeAction(
  action: BroadcastAction,
  playback: StrikePlayback,
  progressSeq?: number,
): BroadcastAction {
  const visible = strikeAtFrame(action, playback);
  if (visible === action && (progressSeq === undefined || progressSeq >= action.lastSeq))
    return action;
  // 空城计先于扣防入账，草船借箭又晚于命中。摘要和明细共用各自的揭晓时点。
  const receipts = visible.receipts.filter((row) => {
    if (row.kind !== "notice") return true;
    if (action.draw?.origin === "trend-pursuit" && row.seq === action.draw.seq)
      return !pursuitPending(action, progressSeq, playback.pending);
    const { outcome } = row;
    if (outcome?.kind === "protection")
      return visible.receipts.some(
        (city) => city.kind === "city" && city.tileIndex === outcome.tileIndex,
      );
    if (outcome?.kind !== "borrow" || progressSeq === undefined) return true;
    if (row.seq === undefined) throw new Error("草船借箭缺少收牌序号");
    return row.seq <= progressSeq;
  });
  return receipts.length === visible.receipts.length ? visible : { ...visible, receipts };
}

function strikeAtFrame(
  action: BroadcastAction,
  { pending, frame }: StrikePlayback,
): BroadcastAction {
  // 保留交割前已公开的变卖与升级，收付和后续技能摘要等卖家的铜钱抵达。
  const { trade } = action;
  if (
    trade &&
    pending.some((row) => row.kind === "treasureTraded" && row.payment === trade.payment)
  )
    action = { ...action, receipts: trade.before };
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
    return {
      ...action,
      tradeUpgrade: undefined,
      receipts: action.receipts.filter((row) => row.kind !== "city"),
    };
  if (frame?.group && frame.group.cities[0].strike === strike.target) {
    const cities = strikeFrames(frame);
    const receipts = action.receipts
      .filter((row) => {
        if (row.kind !== "city") return true;
        const city = cities.find(({ strike }) => strike.tileIndex === row.tileIndex);
        if (!city || !city.loss) return true;
        return strikeRevealed(city, true);
      })
      .map((row) =>
        row.kind === "city"
          ? { ...row, cash: row.cash.filter(({ kind }) => kind === "capitalLoss") }
          : row,
      );
    return { ...action, receipts };
  }
  const hit = frame?.strike === strike.target && strikeRevealed(frame, false);
  const receipts = hit
    ? action.receipts.map((row) => {
        if (row.kind !== "city") return row;
        const cash =
          frame.stage === "retained"
            ? row.cash.filter((payment) => payment.kind === "capitalLoss")
            : [];
        return { ...row, cash };
      })
    : strike.before.filter((row) => row.kind === "notice");
  return { ...action, receipts };
}

/** 公道买卖挂债后，沙盘与播报继续按同一实际回合的升级进度显示。 */
export function visibleTradeUpgrade(
  groups: readonly BroadcastGroup[],
  turn: number,
  playback: StrikePlayback,
) {
  const trade = groups
    .find((group) => group.kind === "turn" && group.turn === turn)
    ?.actions.find((action) => action.tradeUpgrade);
  return trade && visibleStrikeAction(trade, playback).tradeUpgrade;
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

const TURNS_PER_PAGE = 5;
const GROUP_ORDER: Record<GroupKind, number> = { opening: -1, roundEnd: 2, turn: 1, roundStart: 0 };

export function firstBroadcastTurn(through: number) {
  return Math.max(1, through - TURNS_PER_PAGE + 1);
}

/** 一段按席公开事实的归组游标。实时批和按需读取的历史共用因果边界。 */
class BroadcastWindow {
  private round: number | null = null;
  turn = 0;
  private groupKind: GroupKind = "turn";
  groups: readonly BroadcastGroup[] = [];
  private action: BroadcastAction | null = null;
  private seq = -1;
  private lastTurn: { turn: number; seat: number; round: number; extra?: true } | null = null;
  private preparingMarch = false;
  private marchBonuses: MarchBonus[] = [];
  private city = createCitySettlementCursor();
  private previousEvent: BroadcastEvent | undefined;

  read(snapshot: SeatSnapshot, board: Board, through: number, first = firstBroadcastTurn(through)) {
    const { log, gameId, players } = snapshot;
    // 轮首授技盖着上一回合号，多取一回合来判明轮界。只折叠所查的一段。
    let index = 0;
    let end = log.length;
    while (index < end) {
      const mid = Math.floor((index + end) / 2);
      if (log[mid].turn < first - 1) index = mid + 1;
      else end = mid;
    }
    const events: HistoricalBroadcastEvent[] = [];
    for (; index < log.length; index++) {
      const { round, turn, category, player, brief, broadcast } = log[index];
      if (turn > through) break;
      if (category === "setup" && first === 1) {
        const seat = player === null ? null : players.findIndex(({ guohao }) => guohao === player);
        if (seat === -1) throw new Error(`开局播报缺少座位 ${player}`);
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
    this.turn = through;
    this.trim(through === snapshot.turnNumber, first);
  }

  fold(
    state: SeatPresentationState,
    batch:
      | { kind: "live"; events: readonly GameEvent[]; playback?: BroadcastPlayback }
      | { kind: "history"; events: readonly HistoricalBroadcastEvent[]; playback?: never },
    results: readonly StrikeResult[] = [],
  ): void {
    const { events, playback } = batch;
    // 实时播报复用整批提取结果。历史和中止没有演出，按公开事件配对。
    const trades = playback ? playback.trades : treasureTransfers(events).trades;
    // 买家先得宝、再触发得陇望蜀，最后收到成交回执。以同一次得宝为起点，保留此前的升级和变卖。
    const deliveries = new Map<TreasureRecord, { before: CitySettlementReadout; seq: number }>();
    const recordHand =
      playback && recordHandChanges(playback.previous, playback.changes, batch.events);
    let contest = playback?.previous?.trendContest;
    let nextResult = 0;
    let response: Extract<PresentationEvent, { kind: "publicCards" }> | undefined;
    let dismantle: Extract<PresentationEvent, { kind: "publicCards" }> | undefined;
    for (const [i, event] of events.entries()) {
      const first = playback && playback.cues[playback.starts[i]];
      const strike = results[nextResult]?.eventIndex === i ? results[nextResult++].strike : null;
      if (batch.kind === "live") {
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
        if (broadcastFact(batch.events[i]) === null) continue;
        this.seq++;
      } else {
        this.seq = batch.events[i].seq;
      }
      this.moveTo(event);
      this.routeAction(state, event);
      collectCitySettlement(this.city, state, event, this.previousEvent);

      if (event.kind === "treasureGained" && trades.size > 0) {
        const before = this.action?.source.kind === "trade" ? this.action.receipts : [];
        deliveries.set(event.treasure, { before, seq: this.seq });
      }
      let trade: BroadcastAction["trade"];
      if (event.kind === "treasureTraded") {
        const treasure = trades.get(event)!;
        const { before, seq } = deliveries.get(treasure)!;
        trade = { payment: event, before, seq };
        recordTreasureTrade(this.city, event, treasure);
      }
      const march = this.readMarch(state, event);
      this.previousEvent = event;
      const notice =
        march !== null && event.kind === "marchArrived"
          ? null
          : formatBroadcastNotice(state, event);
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
          if (first?.kind !== "treasureExploration") throw new Error("探宝播报缺少当次判词");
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
        const draw = publicDraw(event, this.seq, action);
        this.update({
          ...action,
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
              title: notice!.title,
              secondary: notice!.secondary,
              creditorSeat: event.creditorSeat,
              sweptCash: event.sweptCash,
            },
          }),
          ...(event.kind === "treasureReturnedToDeck" &&
            action.bankruptcy && {
              bankruptcy: {
                ...action.bankruptcy,
                returned: event.treasure,
                title: `破产 · ${event.treasure.name}未成交`,
                secondary:
                  [action.bankruptcy.secondary, action.tradeUpgrade?.retained]
                    .filter(Boolean)
                    .join(" · ") || undefined,
              },
            }),
          ...(event.kind === "propertyBought" &&
            first?.kind === "sealStamped" && {
              purchase: first.purchase,
            }),
          ...(((event.kind === "jinnangVoided" && event.result.kind === "whole") ||
            event.kind === "jinnangRestored") && {
            verdict: {
              event,
              seq: this.seq,
              before: action.receipts,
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
        // 同批收到横征实收时，汇总款已按实扣前余额遮住变化（含处变不惊、未含渔利）。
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
        // 仅剩银两时，自动领奖与竞赛拼点同批。判词前不能从余额看出胜者。
        if (
          event.kind === "cashChanged" &&
          (event.reason === "skill" || event.reason === "contest-prize")
        ) {
          const sound = first?.kind === "cashDelta" && first.sound;
          const skill = sound && sound !== "pay" && sound.skill;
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
      if (event.kind === "duelResolved") this.closeAction();
    }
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

  private createAction(source: BroadcastActionSource): BroadcastAction {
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

  private openAction(source: BroadcastActionSource): void {
    this.closeAction();
    this.action = this.createAction(source);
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
          const targets =
            event.targetTiles === undefined
              ? event.targetSeats.map((index) => state.players[index].guohao)
              : event.targetTiles.map((index) => state.board.at(index).name);
          if (event.fireWall) {
            const target = state.board.at(event.fireWall.sourceTileIndex).name;
            const range = targets.length === 0 ? "没有城池受击" : `受击范围 ${targets.join("、")}`;
            this.action = { ...this.action!, targets: `${target} · ${range}` };
          } else if (targets.length > 0)
            this.action = { ...this.action!, targets: targets.join("、") };
        } else if (current !== "jinnang" && current !== "march" && current !== "duel") {
          // 决胜加点在决胜判词之前公布。寻宝加点则仍属于原锦囊。
          this.openAction({ kind: "duel", seat: null });
        }
        break;
      case "trendRestUnpaid":
        this.openAction({ kind: "settlement", seat: null });
        break;
      case "contestPrizeGranted":
      case "jinnangDrawn":
        if (event.kind === "jinnangDrawn") {
          // 领奖、净化和追击的补牌都接回原行动。
          if (event.origin === "contest-prize" || event.origin === "purify") break;
          if (event.origin === "trend-pursuit") break;
          // 百业兴旺的卖方补牌和后续清偿、技能都归本次成交。
          if (event.origin === "trend-trade" && current === "trade") break;
          // 制衡的弃置与补牌共用一次行动，洗回不产生新的播报行。
          if (
            this.previousEvent?.kind === "skillActivated" &&
            this.previousEvent.skillKind === "exchange"
          )
            break;
        }
        this.openAction({ kind: "settlement", seat: seat() });
        break;
      case "skillActivated":
        this.openAction({ kind: "skill", seat: seat(), skillId: event.skillId });
        if (event.skillKind === "fireBlast")
          this.action = { ...this.action!, targets: state.board.at(event.targetTileIndex).name };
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
        if (this.action === null) this.openAction({ kind: "settlement", seat: seat() });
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

  private readMarch(state: SeatPresentationState, event: BroadcastEvent): BroadcastMarch | null {
    recordMarchBonus(this.marchBonuses, event, state.players);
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
        return {
          ...march,
          die: event.die,
          totalSteps: event.totalSteps,
          ...(bonuses.length > 0 && { bonuses }),
        };
      }
      case "marchArrived":
      case "capitalHalt":
        return { ...march, arrival: marchLanding(state, event).arrival };
    }
  }

  private update(action: BroadcastAction): void {
    action = { ...action, lastSeq: this.seq };
    this.action = action;
    const kind = this.groupKind;
    const turn = kind === "roundStart" ? this.turn + 1 : this.turn;
    const round = this.round;
    if (round === null) throw new Error("播报缺少收到事件的轮次");
    const id = `${round}/${turn}/${kind}`;
    const group = this.groups.find((item) => item.id === id);
    const owner = kind === "turn" && this.lastTurn?.turn === turn ? this.lastTurn : null;
    if (group === undefined) {
      this.groups = [...this.groups, { id, round, turn, kind, ...owner, actions: [action] }].sort(
        (a, b) => b.turn - a.turn || GROUP_ORDER[b.kind] - GROUP_ORDER[a.kind],
      );
      return;
    }
    const actions = group.actions.some((item) => item.id === action.id)
      ? group.actions.map((item) => (item.id === action.id ? action : item))
      : [action, ...group.actions];
    this.groups = this.groups.map((item) =>
      item === group ? { ...group, ...owner, actions } : item,
    );
  }

  trim(includeRoundStart = true, first = firstBroadcastTurn(this.turn)) {
    const keepFrom = first === 1 ? 0 : first;
    const keepThrough =
      includeRoundStart && this.groupKind === "roundStart" ? this.turn + 1 : this.turn;
    const inWindow = ({ turn }: BroadcastGroup) => turn >= keepFrom && turn <= keepThrough;
    if (!this.groups.every(inWindow)) this.groups = this.groups.filter(inWindow);
  }

  /** 事件先到、摘要随后时，演出引用仍指向在途的命中和铜钱。 */
  retainPlayback(previous: readonly BroadcastGroup[]) {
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

/** 向前翻页用上页 firstTurn - 1。实时窗口移动时，指定首回合只补刚移出的那一段。 */
export function readBroadcastHistory(
  snapshot: SeatSnapshot,
  board: Board,
  through = snapshot.turnNumber,
  firstTurn = firstBroadcastTurn(through),
) {
  const window = new BroadcastWindow();
  window.read(snapshot, board, through, firstTurn);
  if (through < snapshot.turnNumber) {
    const turns = new Set(
      window.groups.filter(({ kind }) => kind === "turn").map(({ turn }) => turn),
    );
    for (let turn = firstTurn; turn <= through; turn++) {
      if (!turns.has(turn)) throw new Error(`公开播报缺少第 ${turn} 回合`);
    }
    if (firstTurn === 1 && !window.groups.some(({ kind }) => kind === "opening"))
      throw new Error("公开播报缺少开局记录");
  }
  return { groups: window.groups, firstTurn, hasMore: firstTurn > 1 };
}

/** 新事件立即续写当前行动，摘要按公开记录恢复同局游标。更早的组由查阅者按需读取。 */
export class RecentBroadcast {
  readonly store = createStore<readonly BroadcastGroup[]>(() => []);
  private gameId: string | null = null;
  private window = new BroadcastWindow();

  clear(): void {
    this.gameId = null;
    this.window = new BroadcastWindow();
    this.store.setState([], true);
  }

  calibrate(snapshot: SeatSnapshot, board: Board): void {
    const next = new BroadcastWindow();
    next.read(snapshot, board, snapshot.turnNumber);
    if (snapshot.gameId === this.gameId) next.retainPlayback(this.window.groups);
    this.gameId = snapshot.gameId;
    this.window = next;
    this.store.setState(next.groups, true);
  }

  accept(
    state: SeatPresentationState,
    events: readonly GameEvent[],
    results: readonly StrikeResult[] = [],
    playback?: BroadcastPlayback,
  ): void {
    if (this.gameId !== state.gameId) {
      this.gameId = state.gameId;
      this.window = new BroadcastWindow();
    }
    this.window.fold(state, { kind: "live", events, playback }, results);
    this.window.trim();
    this.store.setState(this.window.groups, true);
  }
}
