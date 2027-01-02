import { roundSkillDecisionOf } from "./round-skill-decisions";
// 客户端投影层 + 下行装配单口(ADR-0016 per-seat 投影的联机侧)——从 room.ts 拆出
// (模块治理 10/11 #327,纯搬不改),#431 起兼营下行装配与校准触发登记。
// 大厅/快照视图 + 锦囊暗牌 per-seat 裁剪 + 单拍下行装配(assembleDownlinkShot:
// 两个传输面共用的唯一装配口,redaction 必经)+ 关键节点校准触发(CALIBRATION_*,
// 类型化 + 档位表覆盖对账)+ 廉价进展指纹。
// 纯函数,零 WS/HTTP/fs 依赖;room.ts 持会话模型,server.ts(传输层)与测试直接消费。
//
// 座位摘要和大厅消息共用房间字段，客户端从任一消息都能读取完整房间信息。
import type { GameCommand, GameEngine, TurnPhase } from "../engine/authority";
import { capitalChoiceOf } from "../engine/setup-flow";
import { requireContestPrizes } from "../engine/contest-prize";
import { bankruptcyChoices } from "../engine/choices";
import { SKILL_SWAP_CARD } from "../engine/jinnang";
import { nextSkillDraftRound } from "../engine/round-skill-draft";
import { publicTrend } from "../engine/world-trend";
import { skillSwapUnavailable } from "../engine/skill-swap";
import { publicWarningReason, LOG_WARNING_PREFIX, type LogEvent } from "../engine/model";
import {
  copyJinnangCounterView,
  reactionQueriesSeat,
  type PendingReaction,
  type ReactionView,
} from "../engine/reaction-window";
import type { GameEvent } from "../engine/game-events";
import { publicJinnangFact, publicMarchArrival } from "../engine/broadcast-record";
import { EVENT_TIERS, type EventKind } from "../engine/event-tiers";
import { publicLandOutcomeOf } from "../engine/movement-flow";
import { createTreasureDeck } from "../engine/treasures";
import { copyTreasureVisit, isTreasureSaleMode } from "../engine/treasure-trade";
import { bankruptcyDecisionOf } from "./bankruptcy-decisions";
import { landDecisionOf } from "./land-decisions";
import { seatDecisionPointOf } from "./player-submissions";
import { reactionTimingOf } from "./reaction-deadline";
import { skillSwapDecisionOf } from "./skill-swap-decisions";
import { treasureDecisionOf } from "./treasure-decisions";
import type { RoomSession } from "./room";
import { reactionChoicesForSeat } from "./reaction-decisions";
import { publicPlayerRecordOf } from "../engine/player-record";
import type {
  SeatDecisionDetails,
  SeatPlayer,
  SeatProgress,
  SeatReaction,
  SeatSummary,
} from "../protocol/seat-record";
// 下行封装构造收口 wire.ts(#429):装配口只管形状与裁剪,序列化不另起炉灶。
// (wire 对本模块/room 的引用全是 type 导入,构建期擦除,无运行时环。)
import {
  encodeDownlink,
  type AutopilotDecision,
  type DecisionOptions,
  type GameLogMsg,
} from "../protocol/wire";

// ──────────────────────────── 纯视图(传输层与持久化都不参与)────────────────────────────
/** 座位元数据:lobbyView/clientView 都从这里取(字段与原 server.ts 一致,客户端依赖)。
 *  guohao(E7/#19):预设国号原样透出(null=未预设/bot,开局由引擎分配)——
 *  大厅据此渲染单字方章;重名预告由客户端用 core/guohao 的同一算法计算。 */
export function seatMeta(r: RoomSession, onlineSeats: Set<number>) {
  return r.seats.map((s, i) => ({
    seat: i,
    kind: s.kind,
    taken: s.kind === "bot" || s.token !== null,
    online: onlineSeats.has(i),
    // 托管中(bot 代打,但身份仍是真人;UI 据此显示「托管」标记,ADR-0028 单一开关)
    autoPilot: r.autoPilot.has(i),
    guohao: s.guohao,
  }));
}

export interface LobbyView {
  type: "lobby";
  roomId: string;
  seatCount: number;
  host: number;
  started: boolean;
  mapId: string | null;
  /** 房间确认的自定义目标身价。null 表示按所选地图默认。 */
  customTarget: number | null;
  seats: ReturnType<typeof seatMeta>;
}

export function lobbyView(r: RoomSession, onlineSeats: Set<number>): LobbyView {
  return {
    type: "lobby" as const,
    roomId: r.roomId,
    seatCount: r.seatCount,
    host: r.hostSeat,
    started: r.engine != null,
    mapId: r.mapId,
    customTarget: r.hostConfig.target === undefined ? null : r.hostConfig.target,
    seats: seatMeta(r, onlineSeats),
  };
}

/** 询问名单只保留本席。匿名占位的数量与顺序也可推断他席是否持牌。 */
function redactReactionView(v: ReactionView, seat: number): ReactionView {
  if (v.kind === "march") return v;
  return {
    ...v,
    ...(v.kind === "jinnang" && v.counter !== undefined
      ? { counter: copyJinnangCounterView(v.counter) }
      : {}),
    queriedBySeat: v.queriedBySeat.filter((responder) => responder === seat),
  };
}

/** 活窗仅回读本席的提交，收窗后由扣牌清单公布实际出牌。 */
function projectSeatReaction(pending: PendingReaction | null, seat: number): SeatReaction | null {
  if (pending === null) return null;
  return {
    seq: pending.seq,
    view: redactReactionView(pending.view, seat),
    answers: pending.answers
      .filter((answer) => answer.seat === seat)
      .map((answer) => ({ ...answer })),
  };
}

type LoggedCommand = GameCommand | { type: "pickCapital"; seat: number; tileIndex: number };

const TREASURE_IDS = new Set(createTreasureDeck().map(({ id }) => id));

function logNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function logTreasureId(value: unknown): string | undefined {
  return typeof value === "string" && TREASURE_IDS.has(value) ? value : undefined;
}

/** 权威记录含上行原文。下行只保留各命令声明的公开字段。 */
function projectLogCommand(cmd: LoggedCommand): Record<string, unknown> | null {
  const { type } = cmd;
  switch (cmd.type) {
    case "rollAndMove":
    case "buyProperty":
    case "upgradeProperty":
    case "endDecision":
    case "declareBankruptcy":
      return { type };
    case "pickCapital":
      return { type, seat: logNumber(cmd.seat), tileIndex: logNumber(cmd.tileIndex) };
    case "resolveTreasureOwner": {
      const action = cmd.action;
      if (action?.type === "skip") return { type, action: { type: action.type } };
      if (isTreasureSaleMode(action?.type)) {
        return {
          type,
          action: { type: action.type, treasureId: logTreasureId(action.treasureId) },
        };
      }
      return { type };
    }
    case "confirmBankruptcySettle":
      return {
        type,
        assets: Array.isArray(cmd.assets)
          ? cmd.assets
              .filter((asset) => asset?.kind === "treasure" || asset?.kind === "property")
              // 摘要未携带地图目录。已成交城池仍由公开结算行记录。
              .map(({ kind, id }) => ({
                kind,
                id: kind === "treasure" ? logTreasureId(id) : undefined,
              }))
          : undefined,
      };
    case "useSkill":
    case "chooseRoundSkill":
    case "chooseContestPrize":
    case "resolveSkillSwap":
    case "useJinnang":
    case "respondReaction":
      // 私有选择留在权威日志，公开战报另有实际宣布和结算行。
      return null;
    default: {
      void (cmd satisfies never);
      // 上行只校验外层，未知命令的内容也可能留在权威日志。
      return { type: "unknown" };
    }
  }
}

/** 座位摘要、日志尾段和回执共用公开日志行序。 */
function projectGameLogLine(line: LogEvent): LogEvent | null {
  if (line.category === "header") {
    const { seed: _seed, ...publicHeader } = JSON.parse(line.detail) as Record<string, unknown>;
    return { ...line, detail: JSON.stringify(publicHeader) };
  }
  if (line.category === "cmd") {
    const cmd = JSON.parse(line.detail) as LoggedCommand;
    const projected = projectLogCommand(cmd);
    if (projected === null) return null;
    return { ...line, detail: JSON.stringify(projected) };
  }
  if (line.category !== "system") return line;
  const { visibility, warning, ...publicLine } = line;
  if (visibility === "private") return null;
  if (visibility === "public") return publicLine;
  if (visibility === "warning") {
    const reason = `${publicWarningReason(warning)}，原文见服务器日志`;
    return { ...publicLine, brief: `[警告] ${reason}`, detail: `${LOG_WARNING_PREFIX}${reason}` };
  }
  if (typeof visibility === "object" && typeof visibility.announcement === "string") {
    return { ...publicLine, detail: visibility.announcement };
  }
  throw new Error("权威系统日志的可见范围缺失或无效");
}

export function projectGameLog(
  log: readonly LogEvent[],
  rawOffset = 0,
  end = log.length,
): LogEvent[] {
  return log.slice(rawOffset, end).flatMap((line) => projectGameLogLine(line) ?? []);
}

/** 权威行游标只在宿主内使用。协议、客户端归档和回执按公开行计数。 */
export interface GameLogCursor {
  rawOffset: number;
  publicOffset: number;
}

export const INITIAL_GAME_LOG_CURSOR: GameLogCursor = { rawOffset: 0, publicOffset: 0 };

/** 每拍仅在权威和公开行号都相同时共用一份投影或编码。 */
export function shareByLogCursor<T extends object>(assemble: (cursor: GameLogCursor) => T) {
  const entries = new Map<string, T>();
  return (cursor: GameLogCursor) => {
    const key = `${cursor.rawOffset}/${cursor.publicOffset}`;
    const cached = entries.get(key);
    if (cached !== undefined) return cached;
    const result = assemble(cursor);
    entries.set(key, result);
    return result;
  };
}

/** 摘要和独立尾段共用这对游标。只有公开区间进入协议。 */
function logAfter(engine: GameEngine, cursor: GameLogCursor) {
  const { log, gameId } = engine;
  const { rawOffset, publicOffset } = cursor;
  if (rawOffset > log.length) throw new Error(`对局 ${gameId} 的日志游标越过末行:${rawOffset}`);
  const lines = projectGameLog(log, rawOffset);
  const next = { rawOffset: log.length, publicOffset: publicOffset + lines.length };
  return { offset: publicOffset, lines, next };
}

export function assembleGameLogDelta(
  engine: GameEngine,
  cursor: GameLogCursor,
  capturedAt: number,
): { next: GameLogCursor; message: GameLogMsg | null } {
  if (cursor.rawOffset === engine.log.length) return { next: cursor, message: null };
  const { offset, lines, next } = logAfter(engine, cursor);
  return {
    next,
    message:
      lines.length === 0
        ? null
        : { type: "gameLog", gameId: engine.gameId, offset, lines, capturedAt },
  };
}

/** 拍终权威确定谁在何处抉择。合并拍按最终状态发布这些公开字段。 */
export function seatProgressOf(e: GameEngine): SeatProgress {
  const { pendingLand, pendingDebt, escrowTreasure, treasureVisitor, lastLandOutcome } = e;
  return {
    phase: e.phase,
    setupPhase: e.setupPhase,
    turnPhase: e.turnPhase,
    attackJinnangPlayed: e.attackJinnangPlayed,
    decisionOwner: e.decisionOwner,
    currentSetupPlayerIndex: e.currentSetupPlayerIndex,
    currentDraftIndex: e.currentDraftIndex,
    offeredCapitals: [...e.offeredCapitals],
    pendingLand:
      pendingLand === null ? null : { kind: pendingLand.kind, propertyId: pendingLand.propertyId },
    pendingDebt:
      pendingDebt === null
        ? null
        : {
            amount: pendingDebt.amount,
            creditor: pendingDebt.creditor?.id ?? null,
            ...(escrowTreasure === null
              ? { reservedTreasureId: null, mode: null }
              : { reservedTreasureId: escrowTreasure.treasure.id, mode: escrowTreasure.mode }),
          },
    treasureVisitor: copyTreasureVisit(treasureVisitor),
    lastLandOutcome: lastLandOutcome === null ? null : publicLandOutcomeOf(lastLandOutcome),
  };
}

export function seatDecisionDetailsOf(
  e: GameEngine,
  seat: number,
  decision?: DecisionOptions,
): SeatDecisionDetails {
  const viewer = e.players[seat];
  const reason =
    viewer !== undefined && viewer.jinnangHand.includes(SKILL_SWAP_CARD)
      ? skillSwapUnavailable(e, seat)
      : undefined;
  const hand = reason === undefined ? {} : { skillSwapUnavailable: reason };
  const skills = {
    roundSkillDraft: roundSkillDecisionOf(e, seat),
    nextSkillDraftRound: nextSkillDraftRound(e, seat),
  };
  if (e.turnPhase === "AwaitingRoundSkillDraft" || seat !== e.decisionOwner)
    return { ...hand, ...skills, choices: [] };
  // 清算授权已经列出了本席资产，同一拍的选项集复用该清单。
  const choices =
    decision?.kind === "bankruptcy" ? bankruptcyChoices(e, decision.assets) : e.choicesFor();
  return { ...hand, ...skills, choices };
}

/** 只保留公开事实，生命周期限于本次同步装配。对手手牌始终为空。 */
function publicSummaryOf(e: GameEngine) {
  const players = e.players.map((player): SeatPlayer => ({
    ...publicPlayerRecordOf(player),
    jinnangHand: [],
    jinnangHandCount: player.jinnangHandCount,
  }));
  return {
    players,
    trend: publicTrend(e.trend),
    contestPrize: structuredClone(e.contestPrize),
    draftOrder: [...e.draftOrder],
    takenCapitalIndices: [...e.takenCapitalIndices],
    jinnangDiscard: [...e.jinnangDiscard],
  };
}

/** 逐席列出可观察事实。私有抉择只给决策席，窥探牌面在当次事件送达。 */
export function projectSeatSummary(e: GameEngine, seat: number) {
  return summaryForSeat(e, seat, publicSummaryOf(e), logAfter(e, INITIAL_GAME_LOG_CURSOR));
}

function summaryForSeat(
  e: GameEngine,
  seat: number,
  shared: ReturnType<typeof publicSummaryOf>,
  { offset, lines, next }: ReturnType<typeof logAfter>,
  progress = seatProgressOf(e),
  details = seatDecisionDetailsOf(e, seat),
): SeatSummary & { logOffset: number } {
  const pendingJinnang = seat === progress.decisionOwner ? e.pendingJinnang : null;
  const pendingSkill = seat === progress.decisionOwner ? e.pendingSkill : null;
  return {
    ...progress,
    ...details,
    gameId: e.gameId,
    turnNumber: e.turnNumber,
    round: e.round,
    roundAnchor: e.roundAnchor,
    trend: shared.trend,
    contestPrize: shared.contestPrize,
    trendContest: structuredClone(
      e.trendContest?.name === "奇谋百出"
        ? {
            ...e.trendContest,
            scoredCards: e.trendContest.scoredCards.filter((c) => c.seat === seat),
          }
        : e.trendContest,
    ),
    activeIndex: e.activeIndex,
    cityDamageBonus: e.cityDamageBonus,
    targetNetWorth: e.targetNetWorth,
    startingCash: e.startingCash,
    isOver: e.isOver,
    winner: e.winner === null ? null : e.winner.id,
    winReason: e.winReason,
    statistics: e.matchStatistics.finished,
    draftOrder: shared.draftOrder,
    takenCapitalIndices: shared.takenCapitalIndices,
    players: shared.players.map((player, index) =>
      index === seat ? { ...player, jinnangHand: [...e.players[index].jinnangHand] } : player,
    ),
    lastRoll: e.presentation.lastRoll,
    lastExploration: e.lastExploration,
    lastMove:
      e.pendingReaction?.view.kind === "march"
        ? e.pendingReaction.view.path
        : e.presentation.lastMove,
    pendingJinnang: pendingJinnang === null ? null : { ...pendingJinnang },
    pendingSkill: pendingSkill === null ? null : { ...pendingSkill },
    pendingReaction: projectSeatReaction(e.pendingReaction, seat),
    jinnangDeckCount: e.jinnangDeckCount,
    jinnangDiscard: shared.jinnangDiscard,
    log: lines,
    logOffset: offset,
    logCount: next.publicOffset,
  };
}

/** 大厅返回房间字段，开局后同时附上接收座位可见的局面。 */
export function clientView(r: RoomSession, onlineSeats: Set<number>, seat: number) {
  return prepareClientView(r, onlineSeats)(seat, INITIAL_GAME_LOG_CURSOR).snapshot;
}

/** 同拍共用公开记录。手牌、竞赛计分牌名、反应窗和抉择仍逐席投影。 */
function prepareClientView(r: RoomSession, onlineSeats: Set<number>) {
  const lobby = lobbyView(r, onlineSeats);
  const engine = r.engine;
  if (engine === null) return () => ({ snapshot: lobby, logCursor: INITIAL_GAME_LOG_CURSOR });
  const shared = publicSummaryOf(engine);
  const logFor = shareByLogCursor((cursor) => logAfter(engine, cursor));
  return (
    seat: number,
    cursor: GameLogCursor,
    progress?: SeatProgress,
    details?: SeatDecisionDetails,
  ) => {
    const log = logFor(cursor);
    return {
      snapshot: {
        ...lobby,
        type: "snapshot" as const,
        ...summaryForSeat(engine, seat, shared, log, progress, details),
      },
      logCursor: log.next,
    };
  };
}

// ──────────────────────────── 事件批逐座位过滤(#381,发送总口单点)────────────────────────────
/** 事件批逐座位过滤(#381,ADR-0020 决策 2 的发送总口单点):逐 kind 审计隐私档位后
 *  重建批——公开事件原样透传,携带他人隐藏信息的事件按 ADR-0016 三档口径裁剪。
 *  穷尽 switch:词汇表新增 kind 未在此登记 = 编译期炸(default 收 never),与快照
 *  投影「新增载荷登记」同纪律;运行时对未知 kind 同样当场炸(零兜底)。
 *
 *  全 kind 隐私审计(2026-10,#381):
 *  - 透传(全桌公开面,原样):
 *    · 生命周期族 gameStarted/setupCompleted/turnEnded/turnStarted/roundEnded/
 *      roundStarted/gameOver;
 *    · 掷骰/行军族 diceRolled/capitalHalt/capitalSelected;
 *    · 城池族 propertyBought/propertyUpgraded/propertyRejected/
 *      assetTransferred/assetLiquidated;
 *    · 金钱族 cashChanged(delta/reason/counterpartSeat 皆公开结算);
 *    · 竞赛领奖 contestPrizeGranted 只公布实际奖项，锦囊仅公布张数；
 *    · 珍宝族 treasureExplored/treasureGained/treasureSold/treasureTraded/treasureStolen——名字是明置
 *      信息:珍宝列表随快照全员可见(ADR-0016「珍宝不裁」),引擎战报公开记名
 *      (jinnang-execution stealTreasure 的 logEvent),窃宝动作本就公开、被窃珍宝对
 *      失主并非未知(失主清点自己公开列表即知丢哪件);
 *    · 锦囊族 jinnangReshuffled(座位+洗回张数:弃堆本明置、洗回张数公开,洗后牌序不外传——
 *      比 ADR-0016 保密口径只少不多)/
 *      jinnangVoided/jinnangRestored/jinnangInflicted/
 *      duelResolved(#636/ADR-0030:拼点本就公开信息,座位/点数/胜者全员同见);
 *  - 裁剪:
 *    · jinnangDrawn 仅摸牌座位可见 cardIds，座位和张数公开。
 *    · skillFired 借箭的攻城方式和原牌公开，入手牌位仅发给收牌席。
 *    · jinnangTargetStepChanged 仅交付操作座位。
 *    · jinnangAnnounced 的牌面和目标公开，离手前的手牌位置仅发给出牌座位。
 *    · dismantleResolved 的弃牌公开，离手前的手牌位置仅发给目标座位。
 *    · reactionAnswered 提交只发本人，收窗时全席可见实际出牌，牌位仅本人可见。
 *    · reactionOpened 与座位摘要共用 redactReactionView。
 *    · marchArrived 只向拦停的城主交付手牌位置。
 *    · peekApplied 只向 viewerSeat 交付窥得的手牌，其他席收到空数组。
 *      窥探双方的座位号公开。 */
export function redactEvents(batch: readonly GameEvent[], seat: number): GameEvent[] {
  return batch.flatMap<GameEvent>((ev) => {
    switch (ev.kind) {
      case "gameStarted":
        return {
          ...ev,
          openingAssets: ev.openingAssets.map(
            ({ jinnangHand, jinnangHandCount, treasures }, index) =>
              index === seat && jinnangHand !== undefined
                ? { jinnangHandCount, jinnangHand, treasures }
                : { jinnangHandCount, treasures },
          ),
        };
      case "reactionOpened":
        return { ...ev, view: redactReactionView(ev.view, seat) };
      case "marchArrived":
        return ev.interceptedBy?.seat === seat ? ev : publicMarchArrival(ev);
      case "peekApplied":
        return ev.viewerSeat === seat ? ev : { ...ev, hand: [] };
      case "jinnangDrawn":
      case "skillFired":
      case "jinnangAnnounced":
      case "skillActivated":
        return ev.seat === seat ? ev : publicJinnangFact(ev);
      case "dismantleResolved":
        return ev.targetSeat === seat ? ev : publicJinnangFact(ev);
      case "jinnangTargetStepChanged":
        return ev.seat === seat ? ev : [];
      case "reactionAnswered": {
        if (ev.spentCards === undefined) return ev.seat === seat ? ev : [];
        const spentCards = ev.spentCards.map((card) =>
          card.seat === seat ? card : { seat: card.seat, cardId: card.cardId },
        );
        // 末答席未必获选。其他座位只收扣牌清单。
        if (ev.seat === seat) return { ...ev, spentCards };
        return { kind: ev.kind, seat: null, round: ev.round, turn: ev.turn, spentCards };
      }
      // ── 透传族(全桌公开,原样)──
      case "setupCompleted":
      case "turnEnded":
      case "turnStarted":
      case "roundEnded":
      case "trendRestUnpaid":
      case "trendChanged":
      case "trendContestChanged":
      case "contestPrizeGranted":
      case "roundSkillDraftOpened":
      case "roundStarted":
      case "gameOver":
      case "diceRolled":
      case "landingResolved":
      case "capitalHalt":
      case "capitalSelected":
      case "propertyBought":
      case "propertyUpgraded":
      case "propertyDamaged":
      case "propertyDefenseRestored":
      case "fireWallImpact":
      case "propertyBurningChanged":
      case "propertyShieldChanged":
      case "cityDamageBonusChanged":
      case "propertyBurningTicked":
      case "propertyRejected":
      case "cashChanged":
      case "treasureExplored":
      case "treasureGained":
      case "treasureSold":
      case "treasureTradeSkipped":
      case "treasureReserved":
      case "treasureReturnedToDeck":
      case "treasureTraded":
      case "treasureStolen":
      case "assetLiquidated":
      case "bankruptcySettled":
      case "bankruptcySwept":
      case "assetTransferred":
      case "skillGained":
      case "playerBankrupt":
      case "jinnangReshuffled":
      case "jinnangExhausted": // #588:双空落空宣告(零转移纯宣告,无座位外隐私字段)
      case "turnDrawSkipped":
      case "skillSwapOpened":
      case "jinnangPhaseResumed":
      case "duelResolved": // 参与座位、点数与胜者均公开
      case "jinnangVoided":
      case "jinnangRestored":
      case "jinnangInflicted":
        return ev;
      default: {
        const unregistered: never = ev; // 词汇表新增 kind 漏登隐私档位 → 编译期在此炸
        void unregistered;
        throw new Error(
          `redactEvents:事件 kind "${(ev as { kind: string }).kind}" 未登记隐私档位(新增事件必须先在此登记口径,#381)`,
        );
      }
    }
  });
}

// ──────────────────────────── 单拍下行装配(#431,发送总口单点执行体)────────────────────────────
export interface SeatDecisionCursor {
  decisionPoint: string | null;
  autopilotDecisionPoint: string | null;
}

interface DownlinkShotBase {
  events: string | null;
  decisionCursor: SeatDecisionCursor;
}

type SnapshotShot = DownlinkShotBase & { snapshot: string; logCursor: GameLogCursor };
type EventsShot = DownlinkShotBase & { snapshot: null; logCursor: null };
export type DownlinkShot = SnapshotShot | EventsShot;

/** 已入座真人可以在对局期间切换本席托管，权限随实际开关转移而更新。 */
export function autopilotDecisionOf(r: RoomSession, seat: number): AutopilotDecision | undefined {
  const engine = r.engine;
  if (
    engine === null ||
    engine.isOver ||
    r.seats[seat]?.token == null ||
    engine.players[seat].isBot
  )
    return undefined;
  return {
    decisionPoint: `${engine.gameId}/autopilot/${seat}/${r.autopilotRevisions[seat]}`,
    on: r.autoPilot.has(seat),
  };
}

/** 落格授权从本席选项集派生。清算则由授权的可变卖资产决定选项可用性。 */
function projectSeatState(
  { engine: e, progress }: { engine: GameEngine; progress: SeatProgress },
  seat: number,
  decisionPoint: string | null,
) {
  if (decisionPoint !== null && e.turnPhase === "AwaitingDecision") {
    const decisionDetails = seatDecisionDetailsOf(e, seat);
    return {
      progress,
      decisionDetails,
      decisionOptions: landDecisionOf(e, decisionDetails.choices),
    };
  }
  const decisionOptions = decisionPoint === null ? undefined : decisionOptionsOf(e, seat);
  return {
    progress,
    decisionDetails: seatDecisionDetailsOf(e, seat, decisionOptions),
    decisionOptions,
  };
}

function decisionOptionsOf(e: GameEngine, seat: number): DecisionOptions {
  if (e.turnPhase === "AwaitingRoundSkillDraft") return { kind: "roundSkillDraft" };
  if (e.phase === "Setup") {
    return {
      kind: "pickCapital",
      options: e.offeredCapitals.map((tileIndex) => {
        const option = capitalChoiceOf(e, seat, tileIndex);
        if (!("tileIndex" in option)) throw new Error(`选都候选 ${tileIndex}：${option.reason}`);
        return option;
      }),
    };
  }
  if (e.turnPhase === "AwaitingJinnang") return { kind: "playJinnang" };
  if (e.turnPhase === "AwaitingSkillSwap") return skillSwapDecisionOf(e);
  if (e.turnPhase === "AwaitingContestPrize")
    return {
      kind: "contestPrize",
      candidates: structuredClone(requireContestPrizes(e.contestPrizes)),
    };
  if (e.turnPhase === "AwaitingTreasureOwner") return treasureDecisionOf(e);
  if (e.turnPhase === "AwaitingBankruptcySettle") return bankruptcyDecisionOf(e);
  if (e.turnPhase === "AwaitingReaction") return reactionChoicesForSeat(e, seat);
  throw new Error(`座位 ${seat} 的决策点没有对应选项：${e.turnPhase}`);
}

/** 单机和联机按接收座位装配同一种 JSON 下行。事件批携带当次授权，首连、重连和校准
 *  附上座位摘要；常规事件拍可跳过整份日志的序列化。日志游标按实际发送的行数计算。 */
export function assembleDownlinkShot(
  r: RoomSession,
  onlineSeats: Set<number>,
  viewerSeat: number,
  batch: readonly GameEvent[],
  withSnapshot: true,
): SnapshotShot;
export function assembleDownlinkShot(
  r: RoomSession,
  onlineSeats: Set<number>,
  viewerSeat: number,
  batch: readonly GameEvent[],
  withSnapshot: false,
  previousDecision?: SeatDecisionCursor,
): EventsShot;
export function assembleDownlinkShot(
  r: RoomSession,
  onlineSeats: Set<number>,
  viewerSeat: number,
  batch: readonly GameEvent[],
  withSnapshot: boolean,
  previousDecision?: SeatDecisionCursor,
): DownlinkShot {
  return prepareDownlinkShot(
    r,
    onlineSeats,
    batch,
    withSnapshot,
  )(viewerSeat, INITIAL_GAME_LOG_CURSOR, previousDecision);
}

/** 每拍只准备一次摘要的公共字段，装配时同时产出本席事件和摘要。 */
export function prepareDownlinkShot(
  r: RoomSession,
  onlineSeats: Set<number>,
  batch: readonly GameEvent[],
  withSnapshot: boolean,
) {
  const summary = withSnapshot ? prepareClientView(r, onlineSeats) : null;
  const engine = r.engine;
  const game = engine === null ? null : { engine, progress: seatProgressOf(engine) };
  const view = engine?.turnPhase === "AwaitingReaction" ? engine.pendingReaction?.view : null;
  return (
    viewerSeat: number,
    cursor: GameLogCursor,
    previousDecision?: SeatDecisionCursor,
  ): DownlinkShot => {
    const reactionTiming =
      view != null && reactionQueriesSeat(view, viewerSeat) ? reactionTimingOf(r) : undefined;
    const decisionPoint = seatDecisionPointOf(r, viewerSeat);
    const state = game === null ? null : projectSeatState(game, viewerSeat, decisionPoint);
    const autopilot = autopilotDecisionOf(r, viewerSeat);
    const decisionCursor = {
      decisionPoint,
      autopilotDecisionPoint: autopilot?.decisionPoint ?? null,
    };
    const visibleEvents = redactEvents(batch, viewerSeat);
    // 房间元数据可单独改变本席的操作权，例如在原反应窗内收回托管。
    const decisionChanged =
      summary === null &&
      previousDecision !== undefined &&
      (decisionPoint !== previousDecision.decisionPoint ||
        decisionCursor.autopilotDecisionPoint !== previousDecision.autopilotDecisionPoint);
    const hasEvents = visibleEvents.length > 0 || decisionChanged;
    if (hasEvents && state === null) throw new Error("未开始的房间不能发送对局事件");
    const decision = {
      reactionTiming,
      decisionPoint,
      decisionOptions: state?.decisionOptions,
      autopilot,
    };
    const events =
      state !== null && hasEvents
        ? encodeDownlink({
            type: "events",
            events: visibleEvents,
            calibration: withSnapshot ? true : undefined,
            progress: state.progress,
            decisionDetails: state.decisionDetails,
            ...decision,
          })
        : null;
    if (summary === null) return { events, decisionCursor, snapshot: null, logCursor: null };
    const { snapshot, logCursor } = summary(
      viewerSeat,
      cursor,
      state?.progress,
      state?.decisionDetails,
    );
    return {
      events,
      decisionCursor,
      snapshot: encodeDownlink(
        snapshot.type === "snapshot" ? { ...snapshot, ...decision } : snapshot,
      ),
      logCursor,
    };
  };
}

// ──────────────────────────── 关键节点校准触发(#388 判定口径,#431 类型化归口)────────────────────────────
// 校准触发登记从 server.ts 归口本模块(#431):与装配口同居一文件——校准判定(何时
// 发 ②)与单拍装配(②怎么配)是同一份下行政策。折叠端不折清单(客户端 event-fold.ts
// 「校准兜底项」)与本校准触发的对账以 #430 档位表(EVENT_TIERS)为底册:
// fold=calibration-only / fold+calibration 的漂移窗即校准的消费面,覆盖关系由下方
// CALIBRATION_COVERAGE 逐 kind 点名(漏点名 = 编译红)。
/** 进入、停留或退出这些抉择相位时，按批次前后的 turnPhase 判断是否校准。 */
export const CALIBRATION_WINDOWS: ReadonlySet<TurnPhase> = new Set([
  "AwaitingJinnang",
  "AwaitingBankruptcySettle",
]);
/** 同一出牌窗内只有私有目标段推进时，由事件交付完整变更。 */
export function isPrivateJinnangStepBatch(
  previous: TurnPhase | null,
  current: TurnPhase | null,
  events: readonly GameEvent[],
): boolean {
  return (
    previous === "AwaitingJinnang" &&
    current === "AwaitingJinnang" &&
    events.length > 0 &&
    events.every((event) => event.kind === "jinnangTargetStepChanged")
  );
}

/** 节点事件校准(#388):开局发牌、破产和中途洗回弃牌时，座位摘要校准可见牌面及数量。
 *  ReadonlySet<EventKind>:kind 改名 = 编译红(同上)。 */
export const CALIBRATION_EVENT_KINDS: ReadonlySet<EventKind> = new Set([
  "gameStarted",
  "playerBankrupt",
  "jinnangReshuffled",
]);
/** 校准兜底 kind 集(#430 档位表推导):fold ∈ {fold+calibration, calibration-only}——
 *  折叠面不精确折/刻意不折,转移由校准快照覆盖(对账底册见下方 CALIBRATION_COVERAGE)。
 *  #529 起兼作窗闭沿校准的判据面:闭沿批为空批或含兜底 kind 才落校准——托管步进经
 *  时钟异步步进(#580 归一单节拍 2s/步)把每个闭沿都冲洗成独立 flush,不限流 doom
 *  全量快照随每次出牌闭沿跟发,退化成逐步广播(违背 ADR-0020「快照不再作为逐步同步
 *  单元」);普通 kind 结算折叠精确,事件批即事实,无需快照随车。 */
const CALIBRATION_BACKED_KINDS: ReadonlySet<EventKind> = new Set(
  (Object.entries(EVENT_TIERS) as [EventKind, (typeof EVENT_TIERS)[EventKind]][])
    .filter(([, tier]) => tier.fold === "fold+calibration" || tier.fold === "calibration-only")
    .map(([kind]) => kind),
);

/** 结算相位和本拍事件共同决定是否校准。私有选目标只交付事件，普通闭沿靠事件折叠。 */
export function shouldCalibrate(
  engine: GameEngine | null,
  previous: TurnPhase | null,
  batch: readonly GameEvent[],
): boolean {
  if (engine === null) return false;
  const { phase, turnPhase } = engine;
  return (
    phase === "Setup" ||
    batch.some((event) => CALIBRATION_EVENT_KINDS.has(event.kind)) ||
    (CALIBRATION_WINDOWS.has(turnPhase) &&
      !isPrivateJinnangStepBatch(previous, turnPhase, batch)) ||
    (previous !== null &&
      CALIBRATION_WINDOWS.has(previous) &&
      (batch.length === 0 || batch.some((event) => CALIBRATION_BACKED_KINDS.has(event.kind))))
  );
}

/** 校准覆盖对账(#431,吃 #430 档位表):fold=calibration-only 的 kind(折叠面刻意
 *  不折,漂移由校准兜)必须在此逐个点名覆盖触发;词汇表新增 calibration-only kind
 *  未点名 = 编译红(强制先想清楚校准谁兜,或回 EVENT_TIERS 改档/声明漂移纯信任
 *  ADR-0020 决策 5 的具体理由)。覆盖触发的登记本体 = 上面两集合 + flush 侧
 *  phase=Setup 判定;fold+calibration 档的漂移窗由同表 why 字段登记,
 *  不在本表重复。 */
export const CALIBRATION_COVERAGE = {
  setupCompleted: "开局校准点:phase=Setup 全程强制全量 + gameStarted 批(finishSetup)",
} as const satisfies {
  readonly [
    K in EventKind as (typeof EVENT_TIERS)[K]["fold"] extends "calibration-only" ? K : never
  ]: string;
};

/** 廉价状态指纹:任何真实进展都会改变它(防 botAct 空转死循环)。
 *  位置移动和回合推进也计入指纹，供驱动器辨识无资源变化的进展。 */
export function fingerprint(e: GameEngine): string {
  return [
    e.phase,
    e.setupPhase,
    e.turnPhase,
    e.turnNumber,
    e.activeIndex,
    e.currentDraftIndex,
    e.pendingRoundSkillDraft?.offers.filter((offer) => offer.confirmedSkillId === null).length,
    e.players
      .map((p) => `${p.cash}:${p.treasures.length}:${p.properties.length}:${p.position}`)
      .join(","),
  ].join("|");
}
