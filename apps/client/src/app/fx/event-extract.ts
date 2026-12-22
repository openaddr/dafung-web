// 事件批 → 表现事件 提取器(#385,ADR-0020 折叠切换③):演出因果的单一消费通路。
// 引擎每次状态转移产出类型化 GameEvent 批(词汇表 src/core/game-events.ts);本模块把
// 一批事件直译为 PresentationEvent[](kind+seat+reason+领域字段 → 骰子/行军/浮字/出牌线/
// 印章/音效/城池宣告/横幅),单机与联机共用
// 同一函数——diff 启发式随本模块落地退役(lastJinnangPlay 留痕旁路已随 #412 移除)。
//
// 提取时定格当时的城格和槽位偏移，播放时只用显示城心投影（ADR-0029）。
// 拦检只取实际走过的前缀，放行后从该城续走。合并批各段沿用对应事件的路径。
import type { GameEvent, GameEventBody } from "@dafung/core/engine/game-events";
import type { BoardAnchor } from "@app/components/board/board-viewport";
import type { BoardPos, MovePath } from "@dafung/core/engine/board";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import type { CityDamageImpact, CityRewardReceipt } from "@dafung/core/engine/city-damage";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import { eventSeat, eventSeatPlayer, type FxPresentedKind } from "@dafung/core/engine/event-tiers";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatReaction, SeatPresentationState } from "@dafung/core/protocol/seat-record";
import { tokenSlotOffset } from "@app/components/board/pawn-geometry";
import { formatBroadcastNotice } from "./broadcast-notice";
import {
  collectCitySettlement,
  createCitySettlementCursor,
  recordMatchNotice,
  recordTreasureTrade,
} from "./city-settlement";
import {
  addReward,
  addStrikeReward,
  cardAimOf,
  tokenAnchorOf,
  type CardAim,
  type StrikeResult,
  type CityIncome,
  cityImprovement,
  cityStatusChange,
  cityStatusBefore,
  localStrike,
  recordCapitalLoss,
  strikeOf,
  strikeLoss,
  type CityStrike,
  type StrikeLoss,
} from "./city-strike";
import { createPublicCardReader } from "./public-cards";
import { openMarchBatch } from "./useMarch";
import { remainingMarchPath } from "./orchestrator";
import { duelSide, settledDuelSides, lastMarchRoad, sameMarchArrival } from "./presentation";
import type { SoundEvent } from "./sound-clips";
import type {
  BankruptcyExitEvent,
  CashArrivalCue,
  CashPresentationEvent,
  CityDamageSound,
  DuelSide,
  FxSink,
  JinnangSettlement,
  LevyPayment,
  MarchArrival,
  MarchBonus,
  MarchCityDraw,
  MarchInspection,
  MarchMoving,
  MarchRoll,
  MarchSegmentFrames,
  MarchStart,
  PassiveSkillCue,
  PresentationEvent,
  PropertyChangedEvent,
  SealEvent,
  SealSound,
  SellerCash,
  TreasureExplorationEvent,
} from "./presentation";

interface ExtractedMarch extends MarchRoll {
  from: number;
  passedDraws: readonly MarchCityDraw[];
}

type MarchDrawCue = NonNullable<MarchSegmentFrames["cityDraw"]>;

/** 归账线索随同一次对局的演出消费跨批保存。 */
interface ExtractCursors {
  /** 本批各条权威事件对应的首个表现事件位置，供公开播报按原顺序交接。 */
  cueStarts: number[];
  /** 合批时最后一个实际回合从哪条表现事件开始。 */
  lastTurnStart: number;
  strike: CityStrike | null;
  jinnang: (JinnangSettlement & { aim: CardAim; reading?: AbortController }) | null;
  marchRoll: ExtractedMarch | null;
  marchBonuses: { turn: number; sources: MarchBonus[] } | null;
  marchInspection: { seat: number; turn: number; tileIndex: number } | null;
  /** 按实际收款席跨批续接，权威末笔到达时一次交接。 */
  cityIncome: CityIncome | null;
  cityRewards: Map<string, CashArrivalCue>;
  citySettlement: ReturnType<typeof createCitySettlementCursor>;
}

export function createExtractCursors(): ExtractCursors {
  return {
    cueStarts: [],
    lastTurnStart: 0,
    strike: null,
    jinnang: null,
    marchRoll: null,
    marchBonuses: null,
    marchInspection: null,
    cityIncome: null,
    cityRewards: new Map(),
    citySettlement: createCitySettlementCursor(),
  };
}

const CITY_DAMAGE_SOUND: Record<CityDamageImpact, CityDamageSound> = {
  hit: "cityHit",
  capitalBreached: "cityBreach",
  demolished: "cityBreach",
  conquest: "cityConquest",
};

// ─────────────────────── 取数辅助(契约违反当场炸出,零兜底) ───────────────────────
function guohaoOf(state: SeatPresentationState, seat: number): string {
  return state.players[seat].guohao;
}

/** propertyId → 棋盘格(单源 core/board tileIndexOfProperty,城不在棋盘=数据 bug 炸出)。 */
function tileOfProperty(state: SeatPresentationState, propertyId: string): number {
  return tileIndexOfProperty(state.board, propertyId);
}

/** 指示线端点在提取时定格。 */
function jinnangLines(
  playerId: string,
  cardId: string,
  from: BoardAnchor,
  targets: readonly BoardAnchor[],
): Extract<PresentationEvent, { kind: "jinnangPlayed" }> {
  return {
    kind: "jinnangPlayed",
    playerId,
    cardId,
    lines: targets.map((to) => ({ from, to })),
  };
}

/** 归属与等级取本次城契，避免购地时提前显示同批后续的公道买卖升级。 */
function propertyChangedEvent(
  state: SeatPresentationState,
  propertyId: string,
  ownerSeat: number | null,
  level: number | null,
): PropertyChangedEvent {
  return {
    kind: "propertyChanged",
    tileIndex: tileOfProperty(state, propertyId),
    level,
    ownerColorIndex: ownerSeat === null ? null : state.players[ownerSeat].colorIndex,
    levelChanged: false,
    ownerChanged: true,
  };
}

/** 银两飞行与音效共用金额来源。都城补给附铜钱雨。 */
function cashMotion(
  state: SeatPresentationState,
  seat: number,
  atTile: number,
  delta: number,
  supply: boolean,
  sound?: CashPresentationEvent["sound"],
): CashPresentationEvent {
  return {
    kind: supply ? "supplyRain" : "cashDelta",
    playerId: state.players[seat].id,
    amount: delta,
    from: { tileIndex: atTile },
    ...(sound === undefined ? {} : { sound }),
  };
}

function cashChangeSound(
  ev: Extract<GameEvent, { kind: "cashChanged" }>,
  cursors: ExtractCursors,
): CashPresentationEvent["sound"] {
  const transfer = ev.counterpartSeat !== undefined;
  if (ev.delta === 0) return undefined;
  if (ev.delta < 0) return transfer ? undefined : "pay";
  if (ev.reason === "supply") {
    if (ev.seat === null || ev.cashAfter === undefined || !Number.isFinite(ev.cashAfter))
      throw new Error("都城补给缺少席位或入账余额");
    return {
      event: "coin",
      supply: {
        seat: ev.seat,
        turn: ev.turn,
        amount: ev.delta,
        cashBefore: ev.cashAfter - ev.delta,
      },
    };
  }
  if (ev.cityReward !== undefined) return cityRewardCue(ev.cityReward, cursors);
  return { event: transfer ? "cashTransfer" : "coin" };
}

function recordIncome(
  state: SeatPresentationState,
  event: Extract<GameEvent, { kind: "cashChanged" }>,
  cursors: ExtractCursors,
) {
  const { round, delta, cashAfter, cityIncomePropertyId, lastCityIncome } = event;
  if (
    !cityIncomePropertyId ||
    cashAfter === undefined ||
    !Number.isFinite(cashAfter) ||
    !Number.isFinite(delta) ||
    delta <= 0 ||
    typeof lastCityIncome !== "boolean"
  )
    throw new Error("守城收益缺少实收或末笔标记");
  const seat = eventSeat(state.players, event);
  const { id, guohao } = state.players[seat];
  const prior = cursors.cityIncome;
  if (prior && prior.round !== round) throw new Error("上一轮守城收益缺少末笔回执");
  const rewards = prior === null ? [] : prior.rewards.map((item) => ({ ...item }));
  addReward(rewards, {
    seat,
    playerId: id,
    guohao,
    amount: delta,
    cashBefore: cashAfter - delta,
    cashAfter,
  });
  const receipt = {
    kind: "cityIncome",
    turn: event.turn,
    round,
    complete: lastCityIncome,
    rewards,
  } as const;
  cursors.cityIncome = lastCityIncome ? null : receipt;
  return receipt;
}

function cityRewardCue(reward: CityRewardReceipt, cursors: ExtractCursors): CashArrivalCue {
  let cue = cursors.cityRewards.get(reward.propertyId);
  if (cue === undefined) {
    cue = { event: "coin" };
    cursors.cityRewards.set(reward.propertyId, cue);
  }
  return cue;
}

function treasureGainKey(event: GameEvent, seat: number | null, treasureId: string): string {
  return `${event.round}/${event.turn}/${seat}/${treasureId}`;
}

/** 窃取和交割都先派得宝。同一批有多次转手时，只把转移前最近一次得宝标为转手。 */
export function treasureTransfers(events: readonly GameEvent[]) {
  const latestGains = new Map<string, Extract<GameEvent, { kind: "treasureGained" }>>();
  const transferredGains = new Map<GameEvent, "treasureStolen" | "treasureTraded">();
  const trades = new Map<GameEvent, TreasureRecord>();
  for (const event of events) {
    if (event.kind === "treasureGained") {
      latestGains.set(treasureGainKey(event, event.seat, event.treasureId), event);
      continue;
    }
    if (event.kind !== "treasureStolen" && event.kind !== "treasureTraded") continue;
    const seat = event.kind === "treasureStolen" ? event.seat : event.buyerSeat;
    const key = treasureGainKey(event, seat, event.treasureId);
    const gain = latestGains.get(key);
    if (gain !== undefined) {
      if (event.kind === "treasureTraded") trades.set(event, gain.treasure);
      transferredGains.set(gain, event.kind);
      latestGains.delete(key);
    }
  }
  return { transferredGains, trades };
}

export function treasureExplorationOf(
  state: BatchState,
  event: Extract<GameEvent, { kind: "treasureExplored" }>,
  events: readonly GameEvent[],
  index: number,
): TreasureExplorationEvent {
  const seat = eventSeat(state.players, event);
  // 事件批从批首顺推。首份摘要和播报只有批末持有记录，扣回本次判词之后的转手。
  const before = state.previousPlayers;
  let treasureCount = (before == null ? state.players : before)[seat].treasures.length;
  const step = before == null ? -1 : 1;
  for (let i = before == null ? events.length - 1 : 0; i !== index; i += step) {
    const change = events[i];
    if (change.kind === "gameStarted") treasureCount = change.openingAssets[seat].treasures.length;
    if (change.kind === "treasureGained" && change.seat === seat) treasureCount += step;
    if (
      (change.kind === "treasureReserved" && change.seat === seat) ||
      (change.kind === "treasureTraded" && !change.fromReserve && change.sellerSeat === seat) ||
      (change.kind === "treasureStolen" && change.victimSeat === seat) ||
      (change.kind === "assetLiquidated" &&
        change.asset.kind === "treasure" &&
        change.seat === seat)
    )
      treasureCount -= step;
    if (change.kind === "bankruptcySwept" && change.creditor !== null) {
      if (change.creditor.seat === seat) treasureCount += step * change.creditor.treasures.length;
      if (change.seat === seat) treasureCount -= step * change.creditor.treasures.length;
    }
  }
  return explorationAt(state, event, treasureCount);
}

/** 探宝后的持有数由结算当时的公开记录或当批事件提供。 */
export function explorationAt(
  state: BatchState,
  event: Extract<GameEvent, { kind: "treasureExplored" }>,
  treasureCount: number,
): TreasureExplorationEvent {
  const seat = eventSeat(state.players, event);
  const { guohao, colorIndex } = state.players[seat];
  return {
    kind: "treasureExploration",
    gameId: state.gameId,
    turn: event.turn,
    seat,
    tileIndex: event.tileIndex,
    guohao,
    colorIndex,
    cityName: state.board.at(event.tileIndex).name,
    outcome: event.outcome,
    treasureCount,
  };
}

/** 提取时定格城格。建都时，旗与印共用这个城格。 */
function sealEvent(
  tileIndex: number,
  char: SealEvent["char"],
  tone?: "gold",
  sound?: SealSound,
): SealEvent {
  return {
    kind: "sealStamped",
    tileIndex,
    char,
    ...(tone === undefined ? {} : { tone }),
    ...(sound === undefined ? {} : { sound }),
  };
}

// ─────────────────────── 行军路径解析 ───────────────────────
/** 逐帧坐标在提取拍定格，末格用棋子层同一套槽位公式。 */
function bakeMarchKeyframes(
  board: SeatPresentationState["board"],
  remainder: MovePath,
  start: MarchStart,
  slot: BoardPos,
  draws: readonly MarchDrawCue[],
): MarchSegmentFrames[] {
  const segments: MarchSegmentFrames[] = [];
  let prev = remainder.from;
  for (const [index, tile] of remainder.traversed.entries()) {
    const isLast = index === remainder.traversed.length - 1;
    const a = board.positionOf(prev);
    const b = board.positionOf(tile);
    const dx = b.x - a.x + (isLast ? slot.x : 0) - (index === 0 ? start.offset.x : 0);
    const dy = b.y - a.y + (isLast ? slot.y : 0) - (index === 0 ? start.offset.y : 0);
    const cityDraw = draws.find(({ tileIndex }) => tileIndex === prev);
    segments.push({
      from: prev,
      distance: Math.hypot(dx, dy),
      to: isLast ? { tileIndex: tile, offset: slot } : { tileIndex: tile },
      ...(cityDraw === undefined ? {} : { cityDraw }),
    });
    prev = tile;
  }
  return segments;
}

/** marchArrived/capitalHalt → tokenMoved(路径取自事件自带 MovePath,#385 不再依赖
 *  引擎 lastMove 单槽——合并批多段行军各播各段;几何在提取拍烤成 keyframes,
 *  ADR-0029 不变量①):
 *  - 主路落点与事件落点对不上:不播动画(棋子由快照终态落位,不做位置 diff 重建);
 *  - 转移前位置(prePosition)已是事件落点:无余段不播;在路径中段=反应窗挂起后续走:
 *    截短为余段(不拽回起点重走,与单机 remainingMarchPath 同公式);pre=路径起点=整段照走;
 *  - pre 不在路径上:无法安全播(陈旧路径),不播。 */
function marchEvent(
  state: SeatPresentationState,
  seat: number,
  ev: { tileIndex: number; path: MovePath },
  start: MarchStart | null,
  slot: BoardPos,
  draws: readonly MarchDrawCue[],
  moving: MarchMoving | undefined,
): PresentationEvent | null {
  const player = state.players[seat];
  const path = ev.path;
  if (path.landIndex !== ev.tileIndex) return null; // 对不上:不播动画,不重建 diff
  // 落点比较用事件自带字段(#597 Q3 零成本修正:旧实现取批终 player.position)
  if (start === null) return null;
  const onPath = path.from === start.tileIndex || path.traversed.includes(start.tileIndex);
  if (!onPath) return null;
  const remainder = remainingMarchPath(path, start.tileIndex, ev.tileIndex);
  if (remainder == null) return null; // 挂起点即落点:无余段可播
  const keyframes = bakeMarchKeyframes(state.board, remainder, start, slot, draws);
  if (moving?.walked === 0 && moving.bonuses?.some(({ kind }) => kind === "jinnang"))
    keyframes[0].marchOrder = true;
  return {
    kind: "tokenMoved",
    playerId: player.id,
    start: moving === undefined ? start : { ...start, turn: moving.turn },
    keyframes,
    ...(moving === undefined ? {} : { march: moving }),
  };
}

type BatchState = SeatPresentationState & {
  /** 批尾已撤旗，倒旗所需的原都城只在同局的上一份公开局面里。 */
  previousPlayers?: SeatPresentationState["players"] | null;
};

/** 只沿公开收支移动余额。清算交割前已变卖的资产计入付款前余额。 */
function balancesBefore(
  state: BatchState,
  events: readonly GameEvent[],
  start: number,
  seats: Iterable<number>,
) {
  const before = state.previousPlayers;
  const players = before == null ? state.players : before;
  const balances = new Map<number, number>();
  for (const seat of seats) balances.set(seat, players[seat].cash);
  // 权威批从批首顺推。只有批末公开资料的首份摘要从尾部扣回尚未揭晓的变化。
  const changes = before == null ? events.slice(start).reverse() : events.slice(0, start);
  const add = (seat: number, delta: number) => {
    const cash = balances.get(seat);
    if (cash !== undefined) balances.set(seat, before == null ? cash - delta : cash + delta);
  };
  for (const event of changes) {
    if (event.kind === "cashChanged") add(eventSeat(players, event), event.delta);
    if (event.kind === "capitalSelected") add(eventSeat(players, event), -event.cost);
    if (event.kind === "propertyBought") add(eventSeat(players, event), -event.price);
    if (event.kind === "assetLiquidated") add(eventSeat(players, event), event.amount);
    if (event.kind === "treasureTraded") {
      add(event.buyerSeat, -event.price);
      add(event.sellerSeat, event.price);
    }
    if (event.kind === "bankruptcySettled" || event.kind === "bankruptcySwept") {
      const seat = eventSeat(players, event);
      if (before == null) {
        // 倒查时，付给城主的清偿已由 treasureTraded 扣回，只有银行债单独还原。
        if (event.kind === "bankruptcySwept") throw new Error("破产扫账缺少批首余额");
        if (event.creditor === null) add(seat, -event.amountPaid);
        continue;
      }
      if (balances.has(seat))
        balances.set(seat, event.kind === "bankruptcySettled" ? event.cashAfter : 0);
      if (event.creditor && balances.has(event.creditor.seat))
        balances.set(event.creditor.seat, event.creditor.cashAfter);
    }
  }
  return balances;
}

/** 横征按首笔实扣前的读数遮住本组变化，绝不按人数推算。 */
function levyPayment(
  state: BatchState,
  events: readonly GameEvent[],
  start: number,
  end: number,
  sellerChanges: readonly SellerCash[],
  aim?: CardAim,
): LevyPayment {
  const amounts = new Map<number, number>();
  for (const event of events.slice(start, end + 1)) {
    if (event.kind !== "cashChanged" || event.delta === 0) continue;
    const seat = eventSeat(state.players, event);
    amounts.set(seat, (amounts.get(seat) ?? 0) + event.delta);
  }
  const balances = balancesBefore(state, events, start, amounts.keys());
  const first = events[start];
  return { kind: "levy", turn: first.turn, first, balances, changes: amounts, aim, sellerChanges };
}

function departingCapital(
  { board, previousPlayers }: BatchState,
  seat: number,
  preceding: readonly GameEvent[],
): BankruptcyExitEvent["capital"] {
  let capital: { propertyId: string; level: number } | null = null;
  if (previousPlayers != null) {
    const { capitalIndex, properties } = previousPlayers[seat];
    if (capitalIndex >= 0) {
      const { propertyId } = board.at(capitalIndex);
      const holding = properties.find((row) => row.propertyId === propertyId);
      if (!holding) throw new Error(`出局席 ${seat} 缺少原都城 ${propertyId} 的持有记录`);
      capital = { propertyId, level: holding.level };
    }
  }
  // 合批时只认出局前已发生的建都、升级和降级。
  for (const event of preceding) {
    if (event.seat !== seat) continue;
    if (event.kind === "capitalSelected")
      capital = { propertyId: event.propertyId, level: event.holding.level };
    if (
      capital !== null &&
      (event.kind === "propertyUpgraded" || event.kind === "propertyDamaged") &&
      event.propertyId === capital.propertyId
    )
      capital.level = event.kind === "propertyUpgraded" ? event.holding.level : event.level;
  }
  if (capital === null) return null;
  return {
    tileIndex: tileIndexOfProperty(board, capital.propertyId),
    level: capital.level,
  };
}

// ─────────────────────── 主提取 ───────────────────────
/**
 * 事件批 → 表现事件(单机/联机共用;数组顺序=播放顺序)。
 * @param state        转移后的座位局面及静态棋盘，供解析坐标和座位归属
 * @param events       本转移(或合并 tick)的事件批(词汇表 core/game-events.ts)
 * @param prePositions 批首各座位棋子位置，供行军截短与批内锦囊定位。未知位置的棋子按水合状态定位。
 * @param selfSeat     当前客户端座位；无本座时只提取公开表现
 */
export function extractBatchEvents(
  state: BatchState,
  events: readonly GameEvent[],
  prePositions?: ReadonlyArray<number | null>,
  selfSeat: number | null = null,
  cursors = createExtractCursors(),
  previousInspection: MarchInspection | null = null,
  previousReaction: Pick<SeatReaction, "seq" | "view"> | null = null,
  pendingSellers: readonly SellerCash[] = [],
): PresentationEvent[] {
  const events_: PresentationEvent[] = [];
  cursors.cueStarts = [];
  cursors.lastTurnStart = 0;
  let paidSkill: GameEvent | undefined;
  // 横征逐席扣款时先派发失银技能，最后一笔才是出牌席的汇总款。
  let levyCollector: number | undefined;
  let levyBonus: { cash: CashPresentationEvent; skill: PassiveSkillCue } | undefined;
  const passedCityDraws: { seat: number; turn: number; cue: MarchDrawCue }[] = [];
  const drawSound = { kind: "sound", event: "jinnangDraw" } as const;
  let arrivalDrawCovered = false;
  let arrivalReport: MarchArrival | null = null;
  const transfers = treasureTransfers(events);
  const deliveries = events.filter((ev) => ev.kind === "treasureTraded");
  // 只续记交割仍在途的卖家。横征逐席实扣与收款席的汇总铜钱同拍揭晓。
  const sellerBalances = new Map(
    pendingSellers.map((row) => [row.sellerSeat, row.sellerCashAfter]),
  );
  let levyPayments: SellerCash[] = [];
  let levyStart: number | undefined;
  function levyReceipt(end: number, skill?: PassiveSkillCue): CashArrivalCue {
    if (levyStart === undefined) throw new Error("横征汇总款缺少对应实扣");
    const levy = levyPayment(state, events, levyStart, end, levyPayments, cursors.jinnang?.aim);
    levyStart = undefined;
    const payments = levyPayments;
    levyPayments = [];
    return {
      event: "cashTransfer",
      levy,
      ...(skill && { skill }),
      ...(payments.length > 0 && { sellerCash: payments }),
    };
  }
  const isDeliveryTurn = (ev: GameEvent, seat: number) =>
    deliveries.some(
      (deal) => deal.buyerSeat === seat && deal.turn === ev.turn && deal.round === ev.round,
    );
  const pre = (seat: number): number | null => prePositions?.[seat] ?? null;
  if (previousInspection !== null) {
    const { seat, turn, tileIndex, die, totalSteps } = previousInspection;
    const from = pre(seat);
    if (from === null) throw new Error("拦检摘要缺少本次行军起点");
    cursors.marchInspection = { seat, turn, tileIndex };
    if (cursors.marchRoll?.seat !== seat || cursors.marchRoll.turn !== turn) {
      cursors.marchRoll = { seat, turn, die, totalSteps, from, passedDraws: [] };
    }
  }
  const tokens = state.players.map(({ id, position, isBankrupt }, seat) => ({
    id,
    position: pre(seat) ?? position,
    isBankrupt,
  }));
  const pendingInspection =
    cursors.marchInspection?.turn === events[0]?.turn ? cursors.marchInspection : null;
  if (pendingInspection !== null) {
    tokens[pendingInspection.seat].position = pendingInspection.tileIndex;
  }
  for (const ev of events) {
    // 本批稍后破产的棋子在那之前仍占槽。
    if (ev.kind === "playerBankrupt") tokens[eventSeat(state.players, ev)].isBankrupt = false;
  }
  const readPublicCard = createPublicCardReader(state.gameId, events, previousReaction, tokens);
  const tokenAnchor = (seat: number) => tokenAnchorOf(tokens, seat);
  const marchStart = (seat: number): MarchStart | null =>
    pre(seat) === null && pendingInspection?.seat !== seat ? null : tokenAnchor(seat);
  const board = state.board;
  const rollFor = (seat: number, turn: number) => {
    const roll = cursors.marchRoll;
    return roll?.seat === seat && roll.turn === turn ? roll : null;
  };
  // 断线时可能错过 turnStarted。即使同席接续额外回合，也只认本次实际回合的来源。
  const bonusesFor = (turn: number) => {
    if (cursors.marchBonuses?.turn !== turn) cursors.marchBonuses = { turn, sources: [] };
    return cursors.marchBonuses.sources;
  };
  const marchActor = (
    { seat, turn, die, totalSteps, bonuses, from, passedDraws }: ExtractedMarch,
    walked: number,
  ) => {
    const { guohao, colorIndex } = state.players[seat];
    return {
      seat,
      turn,
      die,
      totalSteps,
      ...(bonuses && { bonuses }),
      guohao,
      colorIndex,
      walked,
      passedDraws,
      origin: from,
    };
  };
  const moving = (roll: ExtractedMarch, approach: readonly number[]): MarchMoving => ({
    ...marchActor(roll, approach.length),
    stage: "moving",
    approach,
  });
  const showUnpairedDraws = (draws: typeof passedCityDraws, playSound: boolean) => {
    for (const { seat, turn, cue } of draws) {
      if (playSound && cue.audible) events_.push(drawSound);
      recordMatchNotice(cursors.citySettlement, turn, {
        text: `${guohaoOf(state, seat)} · ${cue.cityName} · 锦囊 +${cue.count}`,
        seat,
        title: `${cue.cityName} · 摸锦囊`,
        figure: { kind: "cards", count: cue.count },
      });
    }
  };
  const moveToken = (
    seat: number,
    ev: { tileIndex: number; path: MovePath },
    turn: number,
    arrivalCards = 0,
  ) => {
    const start = marchStart(seat);
    tokens[seat].position = ev.tileIndex;
    const draws = passedCityDraws.splice(0);
    const cues = draws.map(({ cue }) => cue);
    if (start !== null)
      start.pendingDraws = cues.reduce((sum, draw) => sum + draw.count, arrivalCards);
    arrivalDrawCovered = cues.some(({ audible }) => audible);
    const roll = rollFor(seat, turn);
    const walked =
      start === null || start.tileIndex === ev.path.from
        ? 0
        : ev.path.traversed.indexOf(start.tileIndex) + 1;
    const march = marchEvent(
      state,
      seat,
      ev,
      start,
      tokenSlotOffset(tokens, tokens[seat]),
      cues,
      roll === null ? undefined : moving(roll, ev.path.traversed.slice(0, walked)),
    );
    // 移动时在离城拍揭示摸牌。暂停和到达读数包含已结算的全段结果，也供吸附或无余段时读取。
    if (roll !== null && cues.length > 0) {
      roll.passedDraws = [
        ...roll.passedDraws,
        ...cues.map(({ audible: _audible, ...draw }) => draw),
      ];
    }
    if (march !== null) events_.push(march);
    if (roll === null) showUnpairedDraws(draws, march === null);
    else if (march === null && arrivalDrawCovered) events_.push(drawSound);
  };

  let duelShown =
    previousReaction?.view.kind === "pindian" && previousReaction.view.preview.kind === "victory";
  let hasSettlementInBatch = false;
  let gainSeal: SealEvent | undefined;
  let fireSource: CityStrike["fireSource"];
  const hits = new Map<string, StrikeLoss>();
  const groups = new Map<string, StrikeResult & { loss: StrikeLoss }>();
  const appendCity = (key: string, result: StrikeResult & { loss: StrikeLoss }) => {
    const first = groups.get(key);
    if (!first) {
      groups.set(key, result);
      events_.push(result);
    } else {
      first.group ??= { cities: [{ strike: first.strike, loss: first.loss }], rewards: [] };
      first.group.cities.push({ strike: result.strike, loss: result.loss });
    }
  };
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const firstCue = events_.length;
    cursors.cueStarts.push(firstCue);
    const previous = events[i - 1];
    const previousSettlement = cursors.citySettlement.readout;
    collectCitySettlement(cursors.citySettlement, state, ev, hasSettlementInBatch, previous);
    const note = (sound?: SoundEvent) => {
      const notice = formatBroadcastNotice(state, ev);
      if (notice !== null) recordMatchNotice(cursors.citySettlement, ev.turn, notice);
      if (sound !== undefined) events_.push({ kind: "sound", event: sound });
    };
    const cardCue = readPublicCard(i);
    if (cardCue !== undefined && ev.kind !== "duelResolved") {
      const { table, enter } = cardCue;
      if (enter === "root") cursors.strike = null;
      if (table.kind === "jinnang") {
        if (
          enter === "root" ||
          cursors.jinnang?.rootSeq !== table.rootSeq ||
          cursors.jinnang.gameId !== state.gameId
        ) {
          cursors.jinnang = {
            gameId: state.gameId,
            rootSeq: table.rootSeq,
            aim: cardAimOf(board, tokens, table),
            ...(table.rootSeq !== null && { reading: new AbortController() }),
          };
        }
        cardCue.reading = cursors.jinnang.reading;
        if (jinnangCardOf(table.root.cardId).targetDomain !== "reaction")
          cardCue.aim = cursors.jinnang.aim;
      }
      if (table.kind === "skill") cardCue.aim = cardAimOf(board, tokens, table);
      if (
        cursors.strike === null &&
        (table.kind === "skill" ||
          (table.kind === "jinnang" &&
            ["cityDamage", "cityDefenseRecovery", "fortify", "fireWall", "purify"].includes(
              jinnangCardOf(table.root.cardId).effect.kind,
            )))
      ) {
        if (!cardCue.aim) throw new Error("攻城缺少原牌指向");
        cursors.strike = strikeOf(state, table, cardCue.aim);
        if (table.kind === "skill")
          events_.push({
            kind: "landPulse",
            at: cardCue.aim.from,
          });
      }
      if (ev.kind !== "jinnangVoided") events_.push(cardCue);
    }
    if (ev.kind === "jinnangPhaseResumed" && cursors.strike)
      throw new Error(`攻城缺少城损或作废判词：${cursors.strike.cardId}`);
    if (
      ev.kind === "turnStarted" ||
      ev.kind === "diceRolled" ||
      ev.kind === "jinnangPhaseResumed"
    ) {
      cursors.strike = null;
      cursors.jinnang = null;
    }
    const strike = cursors.strike;
    // 链终后各城按命中回执定位，保留原牌的真实火源供静态查阅。
    if (
      cardCue?.retire &&
      cardCue.table.kind === "jinnang" &&
      cardCue.table.targets.kind === "city" &&
      cardCue.table.targets.fireWall
    ) {
      const tileIndex = cardCue.table.targets.fireWall.sourceTileIndex;
      fireSource = {
        turn: ev.turn,
        tileIndex,
        cityName: board.at(tileIndex).name,
        aim: cardCue.aim,
      };
      cursors.strike = null;
    }
    switch (ev.kind) {
      case "roundSkillDraftOpened":
      case "roundStarted":
        events_.push({ kind: "roundOpened" });
        break;
      case "gameStarted":
        events_.push({ kind: "sound", event: "gameStart" });
        break;
      case "diceRolled": {
        // 掷骰签单节拍(#927,统一原则):不再区分 bot/人类速度档,点数直译。
        const seat = eventSeat(state.players, ev);
        const bonuses = bonusesFor(ev.turn);
        cursors.marchBonuses = null;
        const roll: ExtractedMarch = {
          seat,
          turn: ev.turn,
          die: ev.die,
          totalSteps: ev.totalSteps,
          ...(bonuses.length > 0 && { bonuses }),
          from: tokens[seat].position,
          passedDraws: [],
        };
        cursors.marchRoll = roll;
        events_.push({ kind: "diceRolled", die: ev.die, march: moving(roll, []) });
        for (const bonus of bonuses) {
          if (bonus.kind !== "skill") continue;
          const { seat, skillId, steps } = bonus;
          events_.push({ kind: "passiveSkill", seat, skillId, steps });
        }
        break;
      }
      case "marchArrived":
      case "capitalHalt": {
        const seat = eventSeat(state.players, ev);
        const interception = ev.kind === "marchArrived" ? ev.interceptedBy : undefined;
        let interceptedBy: MarchArrival["interceptedBy"];
        if (interception !== undefined) {
          const owner = eventSeatPlayer(state.players, interception.seat, ev.kind);
          interceptedBy = { guohao: owner.guohao, cardId: interception.cardId };
          events_.push(
            jinnangLines(owner.id, interception.cardId, tokenAnchor(interception.seat), [
              tokenAnchor(seat),
            ]),
          );
          note();
        }
        const capitalHalt = ev.kind === "capitalHalt";
        const ownCapital = capitalHalt || ev.tileIndex === ev.path.capitalIndex;
        const roll = rollFor(seat, ev.turn);
        let cards = 0;
        for (let j = i + 1; j < events.length; j++) {
          const result = events[j];
          if (result.turn !== ev.turn || result.kind === "turnEnded") break;
          if (
            result.seat === seat &&
            result.kind === "jinnangDrawn" &&
            result.reason === "cityArrived" &&
            result.tileIndex === ev.tileIndex
          )
            cards += result.count;
        }
        moveToken(seat, ev, ev.turn, cards);
        if (roll !== null) {
          arrivalReport = {
            ...marchActor(roll, ev.path.traversed.length),
            stage: "arrived",
            lastRoad: lastMarchRoad(ev.path),
            tileIndex: ev.tileIndex,
            cityName: board.at(ev.tileIndex).name,
            ...(interceptedBy !== undefined && { interceptedBy }),
            ...(interceptedBy === undefined &&
              cursors.marchInspection?.turn === ev.turn &&
              cursors.marchInspection.seat === seat && { resumed: true }),
            capitalHalt,
            ownCapital,
            cards,
          };
          events_.push({ kind: "marchReadout", readout: arrivalReport });
        }
        if (ownCapital) events_.push(sealEvent(ev.tileIndex, "驻", undefined, null));
        cursors.marchInspection = null;
        cursors.marchRoll = null;
        break;
      }
      case "capitalSelected": {
        // 以公开建都事件为准，所有席位在实际都城落印升旗。
        const seat = eventSeat(state.players, ev);
        tokens[seat].position = ev.tileIndex;
        events_.push({
          kind: "capitalFounded",
          seat,
          candidates: ev.offeredCapitals,
          cost: ev.cost,
          balance: balancesBefore(state, events, i, [seat]).get(seat)! - ev.cost,
          seal: sealEvent(ev.tileIndex, "筑", undefined, "stamp"),
          city: propertyChangedEvent(state, ev.propertyId, seat, ev.holding.level),
        });
        break;
      }
      case "propertyBought": {
        // 购地把印章和铜钱入囊合在钤定拍，价款由右栏回执显示。
        const seat = eventSeat(state.players, ev);
        const cashBefore = balancesBefore(state, events, i, [seat]).get(seat)!;
        events_.push(
          {
            ...sealEvent(tileOfProperty(state, ev.propertyId), "据", undefined, "buy"),
            purchase: { turn: ev.turn, propertyId: ev.propertyId, cashBefore, price: ev.price },
          },
          propertyChangedEvent(state, ev.propertyId, seat, ev.holding.level),
        );
        break;
      }
      case "propertyUpgraded": {
        const result = cityImprovement(state, ev, i);
        events_.push({
          strike: result.strike,
          kind: "propertyChanged",
          tileIndex: tileOfProperty(state, ev.propertyId),
          level: ev.holding.level,
          ownerColorIndex: state.players[eventSeat(state.players, ev)].colorIndex,
          levelChanged: true,
          ownerChanged: false,
          sound: "upgrade",
        });
        events_.push(result);
        break;
      }
      case "propertyDamaged": {
        cursors.cityRewards.delete(ev.propertyId);
        const owner = eventSeat(state.players, ev);
        const fromCard = ev.origin === "jinnang" || ev.origin === "fireBlast";
        if (fromCard) cursors.strike = null;
        const action = fromCard
          ? strike
          : localStrike(state, ev.sourceSeat === null ? owner : ev.sourceSeat, ev.propertyId);
        if (action === null) throw new Error("攻城命中缺少原牌");
        if (ev.origin === "fireWall") {
          if (fireSource === undefined) throw new Error("火烧连营命中缺少已公布的火源");
          action.fireSource = fireSource;
        }
        // 火烧连营沿用整张牌的最重音。逐城读数不依赖声音。
        const sound =
          ev.impact === null ||
          ev.origin === "normal" ||
          ev.origin === "fireWall" ||
          (ev.origin === "burning" && ev.impact === "hit")
            ? null
            : CITY_DAMAGE_SOUND[ev.impact];
        const loss = strikeLoss(state, action, ev, events, i, sound);
        if (loss.beforeShield > 0)
          loss.shieldExpiresRound =
            ev.shield === null
              ? cityStatusBefore(state.previousPlayers, events, i, owner, ev.propertyId).shield
                  ?.expiresRound
              : ev.shield.expiresRound;
        hits.set(ev.propertyId, loss);
        // 攻陷的播报条目由下一条易主回执创建。
        const eventIndex = loss.takeover === null ? i : i + 1;
        const result = {
          kind: "strikeResult",
          turn: ev.turn,
          strike: action,
          eventIndex,
          loss,
        } as const;
        // 火烧连营的首笔随后收齐同次施放各城和合计实收。
        if (cursors.jinnang && (ev.origin === "jinnang" || ev.origin === "fireWall"))
          cursors.jinnang.city ??= result;
        if (ev.origin !== "fireWall" && ev.origin !== "burning") {
          events_.push(result);
          break;
        }
        if (ev.origin === "fireWall" && !Number.isSafeInteger(ev.fireWallSeq))
          throw new Error("火烧连营命中缺少施放编号");
        const key = ev.origin === "fireWall" ? `fireWall/${ev.fireWallSeq}` : `burning/${ev.turn}`;
        appendCity(key, result);
        break;
      }
      case "propertyDefenseRestored":
        events_.push(cityImprovement(state, ev, i, strike));
        cursors.strike = null;
        note();
        break;
      case "propertyBurningChanged":
      case "propertyShieldChanged": {
        if (ev.kind === "propertyBurningChanged" && ev.burning !== null) break;
        if (ev.kind === "propertyBurningChanged" || ev.reason !== "ownershipChanged") {
          const before = cityStatusBefore(
            state.previousPlayers,
            events,
            i,
            eventSeat(state.players, ev),
            ev.propertyId,
          );
          const result = cityStatusChange(state, ev, i, strike, before);
          if (result.loss.origin === "expired")
            appendCity(`expired/${ev.round}/${ev.seat}`, result);
          else {
            events_.push(result);
            cursors.strike = null;
          }
        }
        note();
        break;
      }
      case "fireWallImpact": {
        // 一张牌只奏一次重音，绑定实际命中它的城。整组读数独立于声音。
        const first = groups.get(`fireWall/${ev.castSeq}`);
        const tile = tileOfProperty(state, ev.propertyId);
        const city = first?.group
          ? first.group.cities.find((hit) => hit.strike.tileIndex === tile)
          : first;
        if (!city || city.strike.tileIndex !== tile || city.loss.impact !== ev.impact)
          throw new Error("火烧连营重音与实际命中不符");
        city.loss.sound = CITY_DAMAGE_SOUND[ev.impact];
        break;
      }
      case "cashChanged": {
        const seat = eventSeat(state.players, ev);
        const cashBefore = sellerBalances.get(seat);
        let change: SellerCash | undefined;
        if (cashBefore !== undefined && ev.delta !== 0) {
          if (ev.reason === "levyAll" || ev.reason === "skill") {
            const sellerCashAfter = cashBefore + ev.delta;
            sellerBalances.set(seat, sellerCashAfter);
            change = {
              kind: "sellerChange",
              turn: ev.turn,
              sellerSeat: seat,
              cashBefore,
              sellerCashAfter,
            };
          } else sellerBalances.delete(seat);
        }
        if (ev.reason === "city-income") {
          events_.push(recordIncome(state, ev, cursors));
          break;
        }
        // 在同批同城的命中上累计实收。权威回执仍逐项写入播报和战报。
        const payment = ev.cityCashLoss ?? ev.cityReward;
        const hit = payment && hits.get(payment.propertyId);
        if (hit && ev.cityCashLoss) {
          recordCapitalLoss(hit, ev);
          break;
        }
        if (hit) {
          addStrikeReward(state, hit, ev);
          break;
        }
        if (ev.reason === "levyAll") {
          // 实扣为零时不触发失银，整张零实收也没有汇总事件。
          if (ev.delta < 0) levyStart ??= i;
          levyCollector = ev.delta < 0 ? ev.counterpartSeat : undefined;
          if (ev.delta < 0 && levyCollector === undefined) throw new Error("横征扣款缺少收款席");
          if (change) levyPayments.push(change);
          if (ev.delta > 0 && levyBonus) {
            if (levyBonus.skill.seat !== seat) throw new Error("横征汇总款与收款席不符");
            // 共用该席已定格的技能起点。交接响一次，技能读数保留自身实收。
            levyBonus.cash.amount += ev.delta;
            levyBonus.cash.sound = levyReceipt(i, levyBonus.skill);
            levyBonus = undefined;
            note();
            break;
          }
        }
        const cash = cashMotion(
          state,
          seat,
          tokens[seat].position,
          ev.delta,
          ev.reason === "supply",
          ev.reason === "levyAll" && ev.delta > 0 ? levyReceipt(i) : cashChangeSound(ev, cursors),
        );
        // 时机派发器在效果落账后立即报告触发。只把同席紧邻的技能实收交给该枚铜钱。
        const next = events[i + 1];
        if (
          ev.reason === "skill" &&
          next?.kind === "skillFired" &&
          next.seat === seat &&
          next.turn === ev.turn &&
          cash.sound &&
          cash.sound !== "pay"
        ) {
          paidSkill = next;
          const skill = {
            kind: "passiveSkill",
            seat,
            skillId: next.skillId,
            cash: ev.delta,
          } as const;
          // 交割派发的技能收入另飞一枚。横征收款席的渔利仍与汇总款同枚交接。
          cash.sound = {
            ...cash.sound,
            skill,
            ...(next.skillId === "chubianbujing" &&
              cursors.jinnang && { jinnang: cursors.jinnang }),
          };
          if (next.skillId === "shengougolei") {
            const march = cursors.marchRoll;
            if (march?.turn !== ev.turn) throw new Error("深沟高垒收入缺少本次行军");
            cash.sound = { ...cash.sound, passedCityMarch: march };
          }
          if (seat === levyCollector && next.moment === "CashLost") {
            if (change) levyPayments.push(change);
            levyBonus = { cash, skill };
          } else if (change) cash.sound = { ...cash.sound, sellerCash: [change] };
          cash.from = tokenAnchor(seat);
        }
        if (cash.kind === "supplyRain") {
          if (arrivalReport?.turn === ev.turn && arrivalReport.seat === seat) {
            if (!cash.sound || cash.sound === "pay" || !cash.sound.supply)
              throw new Error("都城补给缺少实际收入");
            arrivalReport.supply = cash.sound.supply;
          }
        }
        note();
        events_.push(cash);
        break;
      }
      case "treasureExplored": {
        const exploration = treasureExplorationOf(state, ev, events, i);
        if (ev.outcome.kind === "gained") exploration.gainSeal = gainSeal;
        events_.push(exploration);
        gainSeal = undefined;
        break;
      }
      case "treasureGained": {
        const seat = eventSeat(state.players, ev);
        const transfer = transfers.transferredGains.get(ev);
        if (transfer === "treasureTraded") break;
        const seal = sealEvent(tokens[seat].position, "得", "gold", transfer ? null : "stamp");
        if (!transfer) gainSeal = seal;
        events_.push(seal);
        break;
      }
      case "treasureTraded": {
        const treasure = transfers.trades.get(ev);
        if (treasure === undefined) throw new Error(`珍宝交割缺少得宝回执：${ev.treasureId}`);
        if (!Number.isSafeInteger(ev.sellerCashAfter) || ev.sellerCashAfter < ev.price)
          throw new Error(`珍宝交割卖家余额无效：${ev.treasureId}`);
        sellerBalances.set(ev.sellerSeat, ev.sellerCashAfter);
        const buyerCashBefore = balancesBefore(state, events, i, [ev.buyerSeat]).get(ev.buyerSeat)!;
        recordTreasureTrade(cursors.citySettlement, ev, treasure);
        // 交易发生在访客停驻的城，城主本人的棋子可能远在别处。
        const tileIndex = tokens[ev.buyerSeat].position;
        events_.push(
          cashMotion(state, ev.sellerSeat, tileIndex, ev.price, false, {
            event: "cashTransfer",
            gainSeal: { tileIndex, char: "得", tone: "gold" },
            sellerCash: [{ ...ev, payment: ev, treasure, buyerCashBefore }],
          }),
        );
        break;
      }
      case "treasureTradeSkipped":
      case "treasureReturnedToDeck":
      case "treasureStolen":
        note();
        break;
      case "assetLiquidated": {
        // 逐件显示变卖所得及城池易主，集中在整批清偿时发声。
        const seat = eventSeat(state.players, ev);
        note();
        events_.push(cashMotion(state, seat, tokens[seat].position, ev.amount, false));
        if (ev.asset.kind === "property")
          events_.push(propertyChangedEvent(state, ev.asset.id, null, null));
        break;
      }
      case "bankruptcySettled": {
        const seat = eventSeat(state.players, ev);
        if (!isDeliveryTurn(ev, seat)) events_.push({ kind: "sound", event: "ledgerClose" });
        break;
      }
      case "propertyBurningTicked": {
        if (ev.actualDamage > 0) {
          const first = groups.get(`burning/${ev.turn}`);
          events_.splice(first ? events_.indexOf(first) : events_.length, 0, {
            kind: "cityBurned",
            tileIndex: tileOfProperty(state, ev.propertyId),
            actualDamage: ev.actualDamage,
          });
        }
        break;
      }
      case "assetTransferred": {
        eventSeat(state.players, ev);
        if (ev.conquest === undefined) {
          events_.push(
            propertyChangedEvent(
              state,
              ev.propertyId,
              ev.toSeat,
              ev.holding === null ? null : ev.holding.level,
            ),
          );
        }
        break;
      }
      case "playerBankrupt": {
        // 先定格出局棋子占用的槽位，再交还给同城的其他棋子。
        const seat = eventSeat(state.players, ev);
        const { id, guohao, colorIndex } = state.players[seat];
        events_.push({
          kind: "bankruptCeremony",
          playerId: id,
          guohao,
          colorIndex,
          capital: departingCapital(state, seat, events.slice(0, i)),
          pawn: tokenAnchor(seat),
        });
        tokens[seat].isBankrupt = true;
        break;
      }
      case "jinnangAnnounced": {
        // 指示线标出目标，右栏回执列出出牌者和锦囊。
        const seat = eventSeat(state.players, ev);
        // 自用的行军加成直接结算。只收公开出牌，不看手牌、弃牌堆或预选。
        const { effect } = jinnangCardOf(ev.cardId);
        if (effect.kind === "marchBonus") {
          const bonuses = bonusesFor(ev.turn);
          const order = bonuses.find(
            (bonus) => bonus.kind === "jinnang" && bonus.cardId === ev.cardId,
          );
          if (order) order.steps += effect.steps;
          else bonuses.push({ kind: "jinnang", cardId: ev.cardId, steps: effect.steps });
        }
        // 识破的指示线由实际结算事件发出。原牌与指示线只定格一次端点。
        if (cardCue?.aim && cardCue.aim.lines.length > 0)
          events_.push({
            kind: "jinnangPlayed",
            playerId: tokens[seat].id,
            cardId: ev.cardId,
            lines: cardCue.aim.lines,
          });
        note();
        break;
      }
      case "skillFired": {
        if (ev !== paidSkill) {
          const seat = eventSeat(state.players, ev);
          const { skillId } = ev;
          const skill = skillById(skillId);
          if (
            ev.moment === "BeforeMarch" &&
            isTriggerSkill(skill) &&
            skill.effect === "moveBonus"
          ) {
            const steps = skill.params?.steps;
            if (steps === undefined) throw new Error(`行军技能 ${skillId} 缺少增步`);
            bonusesFor(ev.turn).push({ kind: "skill", seat, skillId, steps });
          } else events_.push({ kind: "passiveSkill", seat, skillId });
        }
        note();
        break;
      }
      case "skillActivated":
      case "skillGained":
        note();
        break;
      case "jinnangVoided": {
        const seat = eventSeat(state.players, ev);
        const { cardId, result } = ev;
        const { userSeat } = result;
        eventSeatPlayer(state.players, userSeat, "jinnangVoided");
        events_.push({
          ...jinnangLines(tokens[seat].id, cardId, tokenAnchor(seat), [tokenAnchor(userSeat)]),
          counter: true,
        });
        if (cardCue !== undefined) events_.push(cardCue);
        if (result.kind !== "counter") events_.push({ kind: "sound", event: "jinnangCountered" });
        if (strike !== null && result.kind === "whole") {
          cursors.strike = null;
          events_.push({ kind: "strikeResult", turn: ev.turn, strike, eventIndex: i, loss: null });
        }
        note();
        break;
      }
      case "jinnangRestored":
        note("jinnangRestored");
        break;
      case "jinnangInflicted":
        note();
        break;
      case "peekApplied": {
        // 窥探弹层(#575,军情密探即时窥探):viewer-only 演出——座位契约校验后按事件
        // 直译(手牌内容随事件走,redactEvents 已逐座位裁、非 viewer 恒空,ADR-0016);
        // 目标国号与所因牌 id 提取期解析进事件(弹层副题/题名用,#1067),无净表现档
        //(hand 空)也照发,弹层组件按 viewerSeat===本座自门(他座客户端零渲染)。
        const viewerSeat = eventSeat(state.players, ev);
        eventSeatPlayer(state.players, ev.targetSeat, "peekApplied.targetSeat");
        events_.push({
          kind: "peekRevealed",
          viewerSeat,
          targetSeat: ev.targetSeat,
          cardId: ev.cardId,
          guohao: guohaoOf(state, ev.targetSeat),
          hand: [...ev.hand],
        });
        break;
      }
      case "reactionOpened": {
        if (ev.view.kind === "march") {
          const { userSeat: seat, tileIndex, path } = ev.view;
          const roll = rollFor(seat, ev.turn);
          moveToken(seat, { path, tileIndex }, ev.turn);
          cursors.marchInspection = { seat, turn: ev.turn, tileIndex };
          if (roll !== null)
            events_.push({
              kind: "marchReadout",
              readout: {
                ...marchActor(roll, path.traversed.length),
                stage: "inspection",
                approach: path.traversed.slice(),
                tileIndex,
                cityName: board.at(tileIndex).name,
              },
            });
        }
        events_.push({ kind: "reactionOpened" });
        break;
      }
      case "reactionAnswered":
        break;
      case "duelResolved": {
        // 点数、胜者来自权威事件；呈现时签面按座位号依序落定。
        if (ev.sides.length < 2) throw new Error("事件消费:duelResolved 至少需要两席");
        if (ev.winnerSeat !== null && !ev.sides.some(({ seat }) => seat === ev.winnerSeat))
          throw new Error(`事件消费:duelResolved.winnerSeat=${ev.winnerSeat} 不在拼点座位中`);
        const sides: DuelSide[] = [...ev.sides]
          .sort((a, b) => a.seat - b.seat)
          .map((roll) => duelSide(roll, state.players));
        let shown: DuelSide[] | null = null;
        if (duelShown) {
          const final = events.find((event) => event.kind === "gameOver");
          // 没有终局时，下一轮活窗直接接管沙盘，不排签面演出。
          if (final) {
            if (!final.statistics) throw new Error("决胜拼点收窗缺少终局统计");
            const rounds = events.slice(i).filter((event) => event.kind === "duelResolved");
            shown = settledDuelSides(
              ev.sides,
              final.statistics.duels.slice(0, -rounds.length),
              state.players,
            );
          }
        }
        events_.push({
          kind: "duelSigns",
          sides,
          winnerSeat: ev.winnerSeat,
          ...(ev.seat === null ? { forVictory: { rolls: ev.sides, selfSeat, shown } } : {}),
        });
        duelShown = false;
        if (cardCue !== undefined) events_.push(cardCue);
        break;
      }
      case "jinnangDrawn": {
        const seat = eventSeat(state.players, ev);
        const ownDraw = seat === selfSeat;
        if (ev.reason === "turnStart") {
          if (ownDraw) events_.push(drawSound);
        } else if (ev.reason === "cityPassed") {
          passedCityDraws.push({
            seat,
            turn: ev.turn,
            cue: {
              tileIndex: ev.tileIndex,
              cityName: board.at(ev.tileIndex).name,
              count: ev.count,
              audible: ownDraw && !passedCityDraws.some(({ cue }) => cue.audible),
            },
          });
        } else {
          // 到达己城仍沿用行军摸牌声。行军未在此批报告实际摸牌时，沿用城格反馈。
          const arrival =
            arrivalReport !== null &&
            sameMarchArrival(arrivalReport, { seat, turn: ev.turn, tileIndex: ev.tileIndex }) &&
            arrivalReport.cards > 0
              ? arrivalReport
              : null;
          if (ownDraw && !arrivalDrawCovered) {
            if (arrival?.ownCapital) arrival.audibleDraw = true;
            else events_.push(drawSound);
          }
          if (!arrival) note();
        }
        break;
      }
      case "jinnangExhausted":
      case "turnDrawSkipped":
        note();
        break;
      case "turnStarted":
        cursors.lastTurnStart = firstCue;
        cursors.marchBonuses = null;
        cursors.marchInspection = null;
        cursors.marchRoll = null;
        break;
      // 这里的已登记事件属于 silent 档，遗漏 presented 事件会触发类型错误。
      // 联机收到未知事件时沿用 ADR-0020 的忽略约定。
      default: {
        const silentKind: Exclude<GameEventBody["kind"], FxPresentedKind> = ev.kind;
        void silentKind;
        break;
      }
    }
    if (strike !== null) {
      for (let j = firstCue; j < events_.length; j++) events_[j].strike = strike;
    }
    const readout = cursors.citySettlement.readout;
    if (readout === previousSettlement) continue;
    hasSettlementInBatch = readout !== null;
    const receipt = {
      kind: "citySettlement",
      readout,
      ...(strike !== null && { strike }),
    } as const;
    events_.push(receipt);
  }
  if (passedCityDraws.length > 0) {
    showUnpairedDraws(passedCityDraws, true);
    events_.push({ kind: "citySettlement", readout: cursors.citySettlement.readout });
  }
  for (const { group } of groups.values()) {
    if (group)
      for (const { loss } of group.cities)
        for (const reward of loss.rewards) addReward(group.rewards, reward);
  }
  return events_;
}

/** 行军锚定(present 前、sync 渲染前调用):把 tokenMoved 烤好的 keyframes 直传
 *  sink 锚定 marchBegin(不变量①:出发槽位和逐帧坐标随表现事件走,播放期
 *  零引擎读取;合并批多段行军各持各的序列)。每轮调用开启一个锚定批。批内同一棋子
 *  各段追加到同一会话。跨批的拦检续行和下一回合行军只要首尾相接就依次播放。 */
export function anchorMarches(events: PresentationEvent[], sink: FxSink): void {
  openMarchBatch();
  for (const ev of events) {
    if (ev.kind === "tokenMoved") sink.marchBegin(ev.playerId, ev.keyframes, ev.start);
  }
}
