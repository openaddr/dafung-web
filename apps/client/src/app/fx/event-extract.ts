// 事件批 → 表现事件 提取器(#385,ADR-0020 折叠切换③):演出因果的单一消费通路。
// 引擎每次状态转移产出类型化 GameEvent 批(词汇表 src/core/game-events.ts);本模块把
// 一批事件直译为 PresentationEvent[](kind+seat+reason+领域字段 → 骰子/行军/浮字/出牌线/
// 印章/音效/城池宣告/横幅),单机与联机共用
// 同一函数——diff 启发式随本模块落地退役(lastJinnangPlay 留痕旁路已随 #412 移除)。
//
// 坐标口径:提取期将事件指定的棋盘格或玩家当前位置换算为逻辑坐标;行军/印章/落格
// 脉冲的播放几何同样在提取拍算死(不变量①提取即定格,
// ADR-0029/#608:tokenMoved 全烤 keyframes、印章与落格脉冲自带坐标),播放期零读
// 可变引擎态。落格用事件自带路径，拦检用开窗城格与单环驿道定格已走前缀；
// 后续行军段从该城续走。每段分别定格，合并批不依赖快照的 lastMove。
import type { GameEvent, GameEventBody } from "@dafung/core/engine/game-events";
import type { BoardPos, MovePath } from "@dafung/core/engine/board";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import type { CityDamageImpact, CityRewardReceipt } from "@dafung/core/engine/city-damage";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { skillById } from "@dafung/core/engine/skills";
import { SKILL_BOOK_ID_PREFIX } from "@dafung/core/engine/treasures";
import {
  activeSkillDefOf,
  eventSeat,
  eventSeatPlayer,
  heroDefOf,
  type FxPresentedKind,
} from "@dafung/core/engine/event-tiers";
import type { SeatPresentationState, SeatTreasure } from "@dafung/core/protocol/seat-record";
import type { ReactionView } from "@dafung/core/engine/reaction-window";
import { tokenSlotOffset } from "@app/components/board/tokenSlots";
import {
  collectCitySettlement,
  createCitySettlementCursor,
  recordTreasureTrade,
} from "./city-settlement";
import { publicCardCues } from "./public-cards";
import { openMarchBatch } from "./useMarch";
import { remainingMarchPath } from "./orchestrator";
import { sameMarchArrival } from "./presentation";
import type { SoundEvent } from "./sound-clips";
import type {
  CashArrivalCue,
  CashPresentationEvent,
  CityDamageSound,
  DuelSide,
  FxSink,
  MarchArrival,
  MarchCityDraw,
  MarchDuelResult,
  MarchInspection,
  MarchMoving,
  MarchRoll,
  MarchSegmentFrames,
  MarchStart,
  PresentationEvent,
  PropertyChangedEvent,
  SealSound,
} from "./presentation";

interface ExtractedMarch extends MarchRoll {
  from: number;
  passedDraws: readonly MarchCityDraw[];
}

type MarchDrawCue = NonNullable<MarchSegmentFrames["cityDraw"]>;

/** 归账线索随同一次对局的演出消费跨批保存。 */
interface ExtractCursors {
  marchRoll: ExtractedMarch | null;
  marchInspection: { seat: number; turn: number; tileIndex: number } | null;
  /** 归账音按末尾一拨持城收益的轮次跨批续接。 */
  cityIncome: { round: number; cue: CashArrivalCue } | null;
  cityRewards: Map<string, CashArrivalCue>;
  citySettlement: ReturnType<typeof createCitySettlementCursor>;
  /** 已抵达的入账按这一张牌去重，演出作废时仍保留它的身份。 */
  fireWallReward: { castSeq: number; cue: CashArrivalCue } | null;
}

export function createExtractCursors(): ExtractCursors {
  return {
    marchRoll: null,
    marchInspection: null,
    cityIncome: null,
    cityRewards: new Map(),
    citySettlement: createCitySettlementCursor(),
    fireWallReward: null,
  };
}

const CITY_DAMAGE_SOUND: Record<CityDamageImpact, CityDamageSound> = {
  hit: "cityHit",
  capitalBreached: "cityBreach",
  demolished: "cityBreach",
  conquest: "cityConquest",
};

// ─────────────────────── 取数辅助(契约违反当场炸出,零兜底) ───────────────────────
// 行动者座位校验单源 core/event-tiers(eventSeat);名将和主动技目录回查同用 heroDefOf 与 activeSkillDefOf。
function guohaoOf(state: SeatPresentationState, seat: number): string {
  return state.players[seat].guohao;
}

/** 玩家锚点(逻辑坐标):当前格。 */
function playerAnchor(
  state: SeatPresentationState,
  seat: number,
): { x: number; y: number; atTile: number } {
  const p = state.players[seat];
  const board = state.board;
  const pos = board.positionOf(p.position);
  return { x: pos.x, y: pos.y, atTile: p.position };
}

/** propertyId → 棋盘格(单源 core/board tileIndexOfProperty,城不在棋盘=数据 bug 炸出)。 */
function tileOfProperty(state: SeatPresentationState, propertyId: string): number {
  return tileIndexOfProperty(state.board, propertyId);
}

/** 指示线端点在提取时定格。 */
function jinnangLines(
  playerId: string,
  cardId: string,
  from: BoardPos,
  targets: readonly BoardPos[],
  sound?: SoundEvent,
): PresentationEvent {
  return {
    kind: "jinnangPlayed",
    playerId,
    cardId,
    lines: targets.map((to) => ({ x1: from.x, y1: from.y, x2: to.x, y2: to.y })),
    ...(sound !== undefined && { sound }),
  };
}

/** 城池宣告事件(ADR-0015):归属色/等级按提取时刻座位视图解析(建城/购地=Lv1 新归属、
 *  扩军=新等级、变卖回无主=无归属)。 */
function propertyChangedEvent(
  state: SeatPresentationState,
  propertyId: string,
  dims: { levelChanged: boolean; ownerChanged: boolean },
): PropertyChangedEvent {
  const tileIndex = tileOfProperty(state, propertyId);
  let ownerColorIndex: number | null = null;
  let level: number | null = null;
  for (const p of state.players) {
    const h = p.properties.find((holding) => holding.propertyId === propertyId);
    if (h != null) {
      ownerColorIndex = p.colorIndex;
      level = h.level;
      break;
    }
  }
  return {
    kind: "propertyChanged",
    tileIndex,
    level,
    ownerColorIndex,
    ...dims,
  };
}

// 名将/主动技目录回查单源 core/event-tiers(heroDefOf/activeSkillDefOf);旧本地
// heroNameOf 的 `?? heroId` 兜底随单源化退役——名将查无是数据 bug,炸出不静默。
function signed(n: number): string {
  return `${n >= 0 ? "+" : "−"}${Math.abs(n)}`;
}

/** 浮字事件(文案类,锚玩家位置)。 */
function textFloater(
  state: SeatPresentationState,
  seat: number,
  text: string,
  sound?: SoundEvent,
): Extract<PresentationEvent, { kind: "textFloat" }> {
  return textFloaterAtTile(state, seat, text, state.players[seat].position, sound);
}

/** 事发城格与棋子现位不同时，浮字用事件指定的城格。 */
function textFloaterAtTile(
  state: SeatPresentationState,
  seat: number,
  text: string,
  tileIndex: number,
  sound?: SoundEvent,
): Extract<PresentationEvent, { kind: "textFloat" }> {
  const pos = state.board.positionOf(tileIndex);
  return {
    kind: "textFloat",
    playerId: state.players[seat].id,
    text,
    x: pos.x,
    y: pos.y,
    atTile: tileIndex,
    ...(sound !== undefined && { sound }),
  };
}

/** propertyId → 城名(数据 bug 当场炸出,零兜底)。 */
function tileNameOfProperty(state: SeatPresentationState, propertyId: string): string {
  return state.board.at(tileOfProperty(state, propertyId)).name;
}

/** 金钱浮字与音效共用金额来源。都城补给附铜钱雨。 */
function cashFloater(
  state: SeatPresentationState,
  seat: number,
  delta: number,
  supply: boolean,
  sound?: CashPresentationEvent["sound"],
): CashPresentationEvent {
  return {
    kind: supply ? "supplyRain" : "cashDelta",
    playerId: state.players[seat].id,
    amount: delta,
    ...playerAnchor(state, seat),
    ...(sound === undefined ? {} : { sound }),
  };
}

function cashChangeSound(
  ev: Extract<GameEvent, { kind: "cashChanged" }>,
  cursors: ExtractCursors,
): CashPresentationEvent["sound"] {
  // 横征的收款方是一笔汇总，没有单个 counterpartSeat。连环计的国库款另行归账。
  const transfer = ev.counterpartSeat !== undefined || ev.reason === "levyAll";
  if (ev.delta === 0) return undefined;
  if (ev.delta < 0) return transfer ? undefined : "pay";
  if (ev.cityReward !== undefined)
    return ev.cityReward.fireWall === undefined
      ? cityRewardCue(ev.cityReward, cursors)
      : fireWallRewardCue(cursors, ev.cityReward.fireWall.castSeq);
  if (ev.reason !== "city-income") return { event: transfer ? "cashTransfer" : "coin" };
  // 轮末可挂起等待技能抉择，后续分发批沿用同一轮的结算声音。
  if (cursors.cityIncome?.round !== ev.round) {
    cursors.cityIncome = { round: ev.round, cue: { event: "coin" } };
  }
  return cursors.cityIncome.cue;
}

function fireWallRewardCue(cursors: ExtractCursors, castSeq: number): CashArrivalCue {
  if (cursors.fireWallReward?.castSeq !== castSeq)
    cursors.fireWallReward = { castSeq, cue: { event: "coin" } };
  return cursors.fireWallReward.cue;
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

/** 窃取和交割都先派得宝。合并批可能出现同书重复入册，只给转移前最近一次得宝定声。 */
function treasureTransfers(events: readonly GameEvent[]) {
  const latestGains = new Map<string, Extract<GameEvent, { kind: "treasureGained" }>>();
  const sounds = new Map<GameEvent, "treasureStolen" | null>();
  const trades = new Map<GameEvent, SeatTreasure>();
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
      sounds.set(gain, event.kind === "treasureStolen" ? "treasureStolen" : null);
      latestGains.delete(key);
    }
  }
  return { sounds, trades };
}

/** 都城停全屏宣告事件(S7 #513):国号/座色/都城名按提取时刻座位视图解析。 */
function haltBannerEvent(
  state: SeatPresentationState,
  seat: number,
  tileIndex: number,
): PresentationEvent {
  const p = state.players[seat];
  return {
    kind: "haltBanner",
    playerId: p.id,
    guohao: p.guohao,
    colorIndex: p.colorIndex,
    cityName: state.board.at(tileIndex).name,
  };
}

/** 印章事件(印章坐标全坐标化,#608 不变量①):格中心在提取期换算进事件,sink
 *  零引擎读取;tileIndex 仅留语义。tone 缺省=朱砂(字面量省略,联合形状不掺 undefined)。 */
function sealEvent(
  state: SeatPresentationState,
  tileIndex: number,
  char: string,
  tone?: "gold",
  sound?: SealSound,
): PresentationEvent {
  const pos = state.board.positionOf(tileIndex);
  return {
    kind: "sealStamped",
    tileIndex,
    x: pos.x,
    y: pos.y,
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
  slot: BoardPos,
  draws: readonly MarchDrawCue[],
): MarchSegmentFrames[] {
  const segments: MarchSegmentFrames[] = [];
  let prev = remainder.from;
  for (const [index, tile] of remainder.traversed.entries()) {
    const isLast = index === remainder.traversed.length - 1;
    const center = board.positionOf(tile);
    const end = isLast ? { x: center.x + slot.x, y: center.y + slot.y } : center;
    const cityDraw = draws.find(({ tileIndex }) => tileIndex === prev);
    segments.push({
      points: [board.positionOf(prev), end],
      flow: [board.positionOf(prev), center],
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
  return {
    kind: "tokenMoved",
    playerId: player.id,
    start: moving === undefined ? start : { ...start, turn: moving.turn },
    keyframes: bakeMarchKeyframes(state.board, remainder, slot, draws),
    ...(moving === undefined ? {} : { march: moving }),
  };
}

/** 耗竭宣告使用归零一击的来源、降级和失城清单，城名按棋盘查得。 */
function exhaustionTextOf(
  state: SeatPresentationState,
  ev: Extract<GameEvent, { kind: "exhaustionResolved" }>,
): string {
  const source = ev.sourceSeat === null ? "无" : guohaoOf(state, ev.sourceSeat);
  const cities = [
    ...ev.downgradedPropertyIds.map((id) => `「${tileNameOfProperty(state, id)}」降 1 级`),
    ...ev.lostPropertyIds.map((id) => `「${tileNameOfProperty(state, id)}」失守`),
  ];
  const damage = cities.length > 0 ? `，外敌乘虚而入，${cities.join("、")}` : "";
  return `体力耗竭（伤害来源：${source}）${damage}，卧床休整 ${ev.restTurns} 回合`;
}

/** 只让当前出牌或主动技的即时结果接声。合并下行的下一动作不抢本动作的宣布。 */
function hasImmediateResolution(
  events: readonly GameEvent[],
  announceIndex: number,
  selfSeat: number | null,
): boolean {
  for (let i = announceIndex + 1; i < events.length; i++) {
    const ev = events[i];
    switch (ev.kind) {
      case "jinnangAnnounced":
        // 识破链属于当前结算。开窗后若同批已有结果，公布判词声就够。
        if (jinnangCardOf(ev.cardId).effect.kind !== "counter") return false;
        break;
      case "heroSkillActivated":
      case "jinnangPhaseResumed":
      case "diceRolled":
      case "turnEnded":
      case "turnStarted":
        return false;
      case "jinnangVoided":
        if (ev.result.kind !== "counter") return true;
        break;
      case "jinnangRestored":
      case "duelResolved":
      case "propertyDamaged":
      case "heroRecruited":
      case "treasureGained":
      case "treasureStolen":
        return true;
      case "cashChanged":
      case "staminaChanged":
        if (ev.delta !== 0) return true;
        break;
      case "peekApplied":
        // 窥方听翻页承接同拍公开宣布；他座仍可听到宣布。
        if (ev.viewerSeat === selfSeat) return true;
        break;
    }
  }
  return false;
}

// ─────────────────────── 主提取 ───────────────────────
/** 终局从合并批内最后一个实际开始的回合切批。 */
export function lastTurnStartIndex(events: readonly GameEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === "turnStarted") return i;
  return -1;
}

/**
 * 事件批 → 表现事件(单机/联机共用;数组顺序=播放顺序)。
 * @param state        转移后的座位局面及静态棋盘，供解析坐标和座位归属
 * @param events       本转移(或合并 tick)的事件批(词汇表 core/game-events.ts)
 * @param prePositions 批首各座位棋子位置，供行军截短与批内锦囊定位。未知位置的棋子按水合状态定位。
 * @param selfSeat     当前客户端座位；无本座时只提取公开表现
 */
export function extractBatchEvents(
  state: SeatPresentationState,
  events: readonly GameEvent[],
  prePositions?: ReadonlyArray<number | null>,
  selfSeat: number | null = null,
  cursors = createExtractCursors(),
  previousInspection: MarchInspection | null = null,
  previousReaction: ReactionView | null = null,
): PresentationEvent[] {
  const events_: PresentationEvent[] = [];
  const cardCues = publicCardCues(state, events, previousReaction);
  const passedCityDraws: { seat: number; cue: MarchDrawCue }[] = [];
  const drawSound = { kind: "sound", event: "jinnangDraw" } as const;
  let arrivalDrawCovered = false;
  let arrivalReport: MarchArrival | null = null;
  let marchDuel: MarchDuelResult | null = null;
  const foldedBooks = new Set<string>();
  const transfers = treasureTransfers(events);
  const deliveries = events.filter((ev) => ev.kind === "treasureTraded");
  const isDeliveryTurn = (ev: GameEvent, seat: number) =>
    deliveries.some(
      (deal) => deal.buyerSeat === seat && deal.turn === ev.turn && deal.round === ev.round,
    );
  const pre = (seat: number): number | null => prePositions?.[seat] ?? null;
  if (previousInspection !== null) {
    const { seat, turn, tileIndex, die } = previousInspection;
    const from = pre(seat);
    if (from === null) throw new Error("拦检摘要缺少本次行军起点");
    cursors.marchInspection = { seat, turn, tileIndex };
    if (cursors.marchRoll?.seat !== seat || cursors.marchRoll.turn !== turn) {
      cursors.marchRoll = { seat, turn, die, from, passedDraws: [] };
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
  // 用批末公开读数扣除本批各实际增减，恢复批首体力。逐项播放时再向前推进。
  const staminaBySeat = state.players.map(({ stamina }) => stamina);
  for (const ev of events) {
    // 本批稍后破产的棋子在那之前仍占槽。
    if (ev.kind === "playerBankrupt") tokens[eventSeat(state.players, ev)].isBankrupt = false;
    if (ev.kind === "staminaChanged") staminaBySeat[eventSeat(state.players, ev)] -= ev.delta;
  }
  const tokenAnchor = (seat: number): BoardPos => {
    const token = tokens[seat];
    const center = state.board.positionOf(token.position);
    const slot = tokenSlotOffset(tokens, token);
    return { x: center.x + slot.x, y: center.y + slot.y };
  };
  const marchStart = (seat: number): MarchStart | null =>
    pre(seat) === null && pendingInspection?.seat !== seat
      ? null
      : { tileIndex: tokens[seat].position, position: tokenAnchor(seat) };
  const board = state.board;
  const rollFor = (seat: number, turn: number) => {
    const roll = cursors.marchRoll;
    return roll?.seat === seat && roll.turn === turn ? roll : null;
  };
  const marchActor = ({ seat, turn, die, passedDraws }: ExtractedMarch, walked: number) => {
    const { guohao, colorIndex } = state.players[seat];
    return { seat, turn, die, guohao, colorIndex, walked, passedDraws };
  };
  const moving = (roll: ExtractedMarch, walked: number): MarchMoving => ({
    ...marchActor(roll, walked),
    stage: "moving",
    resuming: walked > 0,
    duel: marchDuel === "stopped" ? null : marchDuel,
  });
  const showUnpairedDraws = (draws: typeof passedCityDraws) => {
    for (const { seat, cue } of draws) {
      if (cue.audible) events_.push(drawSound);
      events_.push(textFloaterAtTile(state, seat, `锦囊 +${cue.count}`, cue.tileIndex));
    }
  };
  const moveToken = (seat: number, ev: { tileIndex: number; path: MovePath }, turn: number) => {
    const start = marchStart(seat);
    tokens[seat].position = ev.tileIndex;
    const draws = passedCityDraws.splice(0);
    const cues = draws.map(({ cue }) => cue);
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
      roll === null ? undefined : moving(roll, walked),
    );
    // 移动时在离城拍揭示摸牌。暂停和到达读数包含已结算的全段结果，也供吸附或无余段时读取。
    if (roll !== null && cues.length > 0) {
      roll.passedDraws = [
        ...roll.passedDraws,
        ...cues.map(({ audible: _audible, ...draw }) => draw),
      ];
    }
    if (march !== null) events_.push(march);
    else if (roll === null) showUnpairedDraws(draws);
    else if (arrivalDrawCovered) events_.push(drawSound);
  };

  let hasSettlementInBatch = false;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const previousSettlement = cursors.citySettlement.readout;
    collectCitySettlement(cursors.citySettlement, state, ev, hasSettlementInBatch);
    const cardCue = cardCues.get(i);
    if (cardCue !== undefined && ev.kind !== "duelResolved") events_.push(cardCue);
    switch (ev.kind) {
      case "roundEnded":
      case "roundStarted":
        break;
      case "gameStarted":
        events_.push({ kind: "sound", event: "gameStart" });
        break;
      case "diceRolled": {
        // 掷骰签单节拍(#927,统一原则):不再区分 bot/人类速度档,点数直译。
        const seat = eventSeat(state.players, ev);
        const roll: ExtractedMarch = {
          seat,
          turn: ev.turn,
          die: ev.die,
          from: tokens[seat].position,
          passedDraws: [],
        };
        cursors.marchRoll = roll;
        marchDuel = null;
        events_.push({ kind: "diceRolled", die: ev.die, march: moving(roll, 0) });
        break;
      }
      case "marchArrived":
      case "capitalHalt": {
        const seat = eventSeat(state.players, ev);
        moveToken(seat, ev, ev.turn);
        const capitalHalt = ev.kind === "capitalHalt";
        const ownCapital = capitalHalt || ev.tileIndex === state.players[seat].capitalIndex;
        const roll = rollFor(seat, ev.turn);
        if (roll !== null) {
          let cards = 0;
          for (let j = i + 1; j < events.length; j++) {
            const result = events[j];
            if (result.turn !== ev.turn || result.kind === "turnEnded") break;
            if (result.seat !== seat) continue;
            if (
              result.kind === "jinnangDrawn" &&
              result.reason === "cityArrived" &&
              result.tileIndex === ev.tileIndex
            )
              cards += result.count;
          }
          arrivalReport = {
            ...marchActor(roll, ev.path.traversed.length),
            stage: "arrived",
            tileIndex: ev.tileIndex,
            cityName: board.at(ev.tileIndex).name,
            duel: marchDuel,
            capitalHalt,
            cards,
          };
          events_.push({ kind: "marchReadout", readout: arrivalReport });
        }
        if (capitalHalt) events_.push(haltBannerEvent(state, seat, ev.tileIndex));
        if (ownCapital) events_.push(sealEvent(state, ev.tileIndex, "驻", undefined, null));
        cursors.marchInspection = null;
        cursors.marchRoll = null;
        break;
      }
      case "capitalSelected": {
        // 选都建城:「筑」章 + 建城宣告(易主维度;联机旧 diff 同款表现,单机由此补齐)
        const seat = eventSeat(state.players, ev);
        tokens[seat].position = ev.tileIndex;
        events_.push(sealEvent(state, ev.tileIndex, "筑", undefined, "stamp"));
        events_.push(
          propertyChangedEvent(state, ev.propertyId, { levelChanged: false, ownerChanged: true }),
        );
        break;
      }
      case "propertyBought": {
        // 购地把印章和铜钱入囊合在钤定拍，价款由右栏回执显示。
        events_.push(
          sealEvent(state, tileOfProperty(state, ev.propertyId), "据", undefined, "buy"),
        );
        events_.push(
          propertyChangedEvent(state, ev.propertyId, { levelChanged: false, ownerChanged: true }),
        );
        break;
      }
      case "propertyUpgraded": {
        events_.push({
          ...propertyChangedEvent(state, ev.propertyId, {
            levelChanged: true,
            ownerChanged: false,
          }),
          sound: "upgrade",
        });
        break;
      }
      case "propertyDamaged": {
        cursors.cityRewards.delete(ev.propertyId);
        if (ev.origin === "normal") {
          if (ev.impact === "demolished") {
            events_.push({
              kind: "propertyChanged",
              tileIndex: tileOfProperty(state, ev.propertyId),
              level: ev.level,
              ownerColorIndex: state.players[eventSeat(state.players, ev)].colorIndex,
              levelChanged: true,
              ownerChanged: false,
              sound: null,
            });
          }
          break; // 外敌乘虚的城声交给耗竭结算。
        }
        if (ev.origin === "fireWall" || ev.impact === "conquest") break;
        if (ev.origin === "burning" && ev.impact === "hit") break;
        events_.push({ kind: "cityDamageSound", event: CITY_DAMAGE_SOUND[ev.impact] });
        break;
      }
      case "fireWallImpact": {
        events_.push({
          kind: "cityDamageSound",
          event: CITY_DAMAGE_SOUND[ev.impact],
          fireWallCue: fireWallRewardCue(cursors, ev.castSeq),
        });
        break;
      }
      case "propertyRejected":
        break;
      case "cashChanged": {
        const fireWall = ev.cityReward?.fireWall;
        const waiting = fireWall?.stage === "awaitingImpact";
        const cash = cashFloater(
          state,
          eventSeat(state.players, ev),
          ev.delta,
          ev.reason === "supply",
          waiting ? undefined : cashChangeSound(ev, cursors),
        );
        if (waiting) cash.beforeFireWallImpact = fireWallRewardCue(cursors, fireWall.castSeq);
        if (
          ev.reason === "supply" ||
          ev.reason === "stock" ||
          ev.cityReward !== undefined ||
          ev.cityIncomePropertyId !== undefined
        ) {
          cash.amountInReceipt = true;
        }
        events_.push(cash);
        break;
      }
      case "treasureExplored": {
        const seat = eventSeat(state.players, ev);
        const { guohao, colorIndex } = state.players[seat];
        events_.push({
          kind: "treasureExploration",
          gameId: state.gameId,
          turn: ev.turn,
          seat,
          tileIndex: ev.tileIndex,
          guohao,
          colorIndex,
          cityName: state.board.at(ev.tileIndex).name,
          outcome: ev.outcome,
        });
        break;
      }
      case "treasureGained": {
        const seat = eventSeat(state.players, ev);
        const folded = foldedBooks.delete(treasureGainKey(ev, seat, ev.treasureId));
        const transfer = transfers.sounds.get(ev);
        let sound: SealSound = null;
        if (transfer !== undefined) {
          sound = transfer;
        } else if (!folded) {
          sound = ev.treasureId.startsWith(SKILL_BOOK_ID_PREFIX) ? "bookSetDown" : "treasure";
        }
        events_.push(sealEvent(state, state.players[seat].position, "得", "gold", sound));
        break;
      }
      case "treasureTraded": {
        const treasure = transfers.trades.get(ev);
        if (treasure === undefined) throw new Error(`珍宝交割缺少得宝回执：${ev.treasureId}`);
        recordTreasureTrade(cursors.citySettlement, ev, treasure);
        // 卖家的归账铜钱沿用交接声，双方读数由右栏显示。
        events_.push({
          ...cashFloater(state, ev.sellerSeat, ev.price, false, { event: "cashTransfer" }),
          amountInReceipt: true,
        });
        break;
      }
      case "treasureStolen": {
        // 窃宝宣告(#385,窃玉偷香):文案浮字锚窃方位置
        const seat = eventSeat(state.players, ev);
        events_.push(
          textFloater(
            state,
            seat,
            `窃得「${state.players[ev.victimSeat].guohao}」的「${ev.treasureName}」`,
          ),
        );
        break;
      }
      case "assetLiquidated": {
        // 逐件显示变卖所得及城池易主，集中在整批清偿时发声。
        const seat = eventSeat(state.players, ev);
        events_.push(cashFloater(state, seat, ev.amount, false));
        if (ev.asset.kind === "property")
          events_.push(
            propertyChangedEvent(state, ev.asset.id, { levelChanged: false, ownerChanged: true }),
          );
        break;
      }
      case "bankruptcySettled": {
        const seat = eventSeat(state.players, ev);
        if (!isDeliveryTurn(ev, seat)) events_.push({ kind: "sound", event: "ledgerClose" });
        break;
      }
      case "propertyBurningTicked": {
        events_.push({
          kind: "cityBurned",
          tileIndex: tileOfProperty(state, ev.propertyId),
          marks: ev.marks,
        });
        break;
      }
      case "assetTransferred": {
        eventSeat(state.players, ev);
        if (ev.conquest === undefined) {
          events_.push(
            propertyChangedEvent(state, ev.propertyId, {
              levelChanged: false,
              ownerChanged: true,
            }),
          );
        } else {
          // 攻陷以该次易主为准。同批后续效果仍可能改变城主。
          const owner =
            ev.toSeat === null
              ? null
              : eventSeatPlayer(state.players, ev.toSeat, "assetTransferred.toSeat");
          events_.push({
            kind: "propertyChanged",
            tileIndex: tileOfProperty(state, ev.propertyId),
            level: owner === null ? null : INITIAL_CITY_LEVEL,
            ownerColorIndex: owner === null ? null : owner.colorIndex,
            levelChanged: false,
            ownerChanged: true,
            sound: ev.conquest === "fireWall" || ev.conquest === "normal" ? null : "cityConquest",
          });
        }
        break;
      }
      case "heroRecruited": {
        events_.push(
          textFloater(
            state,
            eventSeat(state.players, ev),
            `${heroDefOf(ev.heroId).name} 来投`,
            "heroRecruited",
          ),
        );
        break;
      }
      case "playerBankrupt": {
        // 破产仪式(S7 #513):倒旗→墨渍→撒币三拍由 sink 串行编排(三音随拍发起),
        // 提取期只锚现场(破产者落点=墨渍/撒币坐标)。
        const seat = eventSeat(state.players, ev);
        tokens[seat].isBankrupt = true;
        const anchor = playerAnchor(state, seat);
        events_.push({
          kind: "bankruptCeremony",
          playerId: state.players[seat].id,
          x: anchor.x,
          y: anchor.y,
        });
        break;
      }
      case "jinnangAnnounced": {
        // 出牌(#281 P2-E):线指方向、字报其名——先各目标出线,再文案浮字。
        const seat = eventSeat(state.players, ev);
        const previous = events[i - 1];
        const followsCounterResult =
          previous?.kind === "jinnangVoided" &&
          previous.result.kind === "counter" &&
          previous.cardId === ev.cardId &&
          previous.seat === seat;
        const sound =
          followsCounterResult || hasImmediateResolution(events, i, selfSeat)
            ? undefined
            : "jinnangAnnounce";
        // 识破的指示线由实际结算事件发出。
        const targets = (ev.reaction === true ? [] : ev.targetSeats)
          .filter((s) => s !== seat)
          .map((s) => {
            eventSeatPlayer(state.players, s, "jinnangAnnounced.targetSeats");
            return tokenAnchor(s);
          });
        if (targets.length > 0) {
          events_.push(jinnangLines(tokens[seat].id, ev.cardId, tokenAnchor(seat), targets, sound));
        }
        // 文案浮字与线独立(自身域无指向也报牌名,与旧 msg 浮字通道同观感)
        events_.push(
          textFloaterAtTile(
            state,
            seat,
            `${guohaoOf(state, seat)} 使用锦囊【${ev.cardId}】`,
            tokens[seat].position,
            targets.length === 0 ? sound : undefined,
          ),
        );
        break;
      }
      case "heroSkillActivated": {
        // 技能施展演出(#850 升档):施法者 token 金圈一拍(fx-svg-pulse 通道,坐标
        // 提取拍烤定,锚施法者当下所在格——landPulse 通道现仅本单一生产者,旧
        // 「行军落事件格定音」生产者已随功能格五型退役,#826/#828)+ 文案浮字升档
        // (cast 档:1.0× brush 字 + 玩家色细描边,色提取烤定;文案与旧口径同串)。
        // 城目标域(#1388 T2)追加「施术者 → 目标城格」指向线(出牌墨线同语系,
        // skillPointed 表现事件;席位域/none 域技无指向不出线)。
        const seat = eventSeat(state.players, ev);
        const anchor = playerAnchor(state, seat);
        events_.push({ kind: "landPulse", tileIndex: anchor.atTile, x: anchor.x, y: anchor.y });
        if (ev.skillKind === "fireBlast") {
          const to = state.board.positionOf(ev.targetTileIndex);
          events_.push({
            kind: "skillPointed",
            playerId: state.players[seat].id,
            lines: [{ x1: anchor.x, y1: anchor.y, x2: to.x, y2: to.y }],
          });
        }
        events_.push({
          kind: "textFloat",
          playerId: state.players[seat].id,
          text: `${guohaoOf(state, seat)} 施展【${activeSkillDefOf(ev.skillId).name}】`,
          skill: { kind: "cast", colorIndex: state.players[seat].colorIndex },
          ...(ev.skillKind !== "relief" &&
            !hasImmediateResolution(events, i, selfSeat) && { sound: "jinnangAnnounce" }),
          ...anchor,
        });
        break;
      }
      case "skillFired": {
        // 被动技击发小签(#850):token 侧技名小签浮现(同 floater 通道渲染档 tag,
        // 不新造层;技名查技表单源,文案不带国号——小签是「技」的宣告,不是「谁」的);
        // 冷却账属 fold 面,本处只产演出。批内若随行掷骰/拼点 overlay,浮字按既有
        // overlay 互斥补发窗延后(orchestrator 同步件判据),小签不在幕下白播。
        const seat = eventSeat(state.players, ev);
        events_.push({
          kind: "textFloat",
          playerId: state.players[seat].id,
          text: skillById(ev.skillId).name,
          skill: { kind: "tag" },
          ...playerAnchor(state, seat),
        });
        break;
      }
      case "skillLearned": {
        // 用书学技(#1146):习得文案浮字锚习得者位置(与来投/施展同通路;技名查技表
        // 单源,书名/消耗随事件不另演——书出册是 fold 面的账,珍宝角标自然回落)。
        const seat = eventSeat(state.players, ev);
        events_.push(
          textFloater(
            state,
            seat,
            `${guohaoOf(state, seat)} 习得【${skillById(ev.skillId).name}】`,
            "skillLearned",
          ),
        );
        break;
      }
      case "heroDismissed": {
        const seat = eventSeat(state.players, ev);
        // 遣散后各册保留得印，书册声集中在遣散浮字。
        for (const skillId of ev.skillIds) {
          foldedBooks.add(treasureGainKey(ev, seat, `${SKILL_BOOK_ID_PREFIX}${skillId}`));
        }
        events_.push(
          textFloater(state, seat, `遣散「${heroDefOf(ev.heroId).name}」,回招募池`, "bookSetDown"),
        );
        break;
      }
      case "jinnangVoided": {
        const seat = eventSeat(state.players, ev);
        const { cardId, result } = ev;
        if (result.kind !== "counter") events_.push({ kind: "sound", event: "jinnangCountered" });
        const { userSeat } = result;
        const targetName = eventSeatPlayer(state.players, userSeat, "jinnangVoided").guohao;
        events_.push(
          jinnangLines(tokens[seat].id, cardId, tokenAnchor(seat), [tokenAnchor(userSeat)]),
        );
        const responder = guohaoOf(state, seat);
        const text =
          result.kind === "counter"
            ? `${responder} 反识破,${targetName} 的【${cardId}】作废`
            : `${responder} 识破!${targetName} 的【${cardId}】${result.verdict === "voided" ? "作废" : "落空"}`;
        events_.push(textFloaterAtTile(state, seat, text, tokens[seat].position));
        break;
      }
      case "jinnangRestored": {
        const seat = eventSeat(state.players, ev);
        events_.push(
          { kind: "sound", event: "jinnangRestored" },
          textFloaterAtTile(
            state,
            seat,
            `${guohaoOf(state, seat)} 的【${ev.cardId}】恢复生效`,
            tokens[seat].position,
          ),
        );
        break;
      }
      case "jinnangInflicted": {
        // 中招宣告(#385,缓兵之计):文案浮字锚中招者位置;实际跳过另有 turnSkipped
        eventSeat(state.players, ev);
        events_.push(textFloater(state, ev.targetSeat, `中【${ev.cardId}】,下回合无法行动`));
        break;
      }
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
          const { userSeat: seat, tileIndex } = ev.view;
          const roll = rollFor(seat, ev.turn);
          const from = roll === null ? tokens[seat].position : roll.from;
          const path = board.computePath(
            from,
            board.forwardDistance(from, tileIndex),
            state.players[seat].capitalIndex,
          );
          moveToken(seat, { path, tileIndex }, ev.turn);
          cursors.marchInspection = { seat, turn: ev.turn, tileIndex };
          if (roll !== null)
            events_.push({
              kind: "marchReadout",
              readout: {
                ...marchActor(roll, path.traversed.length),
                stage: "inspection",
                cityName: board.at(tileIndex).name,
              },
            });
          marchDuel = null;
        }
        events_.push({ kind: "reactionOpened" });
        break;
      }
      case "reactionAnswered": {
        const ambush = ev.spentCards?.find(
          ({ cardId }) => jinnangCardOf(cardId).effect.kind === "ambush",
        );
        if (ambush === undefined) break;
        // 拦检的拼点与应答同转移，另一位拼点者就是行人。
        const { seat, cardId } = ambush;
        eventSeatPlayer(state.players, seat, "拦检者");
        const duel = events[i + 1];
        if (duel?.kind !== "duelResolved" || duel.seat !== seat)
          throw new Error("reactionAnswered:拦检出牌后缺拼点结算");
        const mover = duel.sides.find((side) => side.seat !== seat);
        if (mover === undefined) throw new Error("reactionAnswered:拦检拼点缺行人");
        eventSeatPlayer(state.players, mover.seat, "拦检行人");
        marchDuel = duel.winnerSeat === seat ? "stopped" : null;
        events_.push(
          jinnangLines(tokens[seat].id, cardId, tokenAnchor(seat), [tokenAnchor(mover.seat)]),
        );
        break;
      }
      case "reactionFailed":
        eventSeat(state.players, ev);
        marchDuel = ev.aRoll === ev.bRoll ? "tie" : "escaped";
        break;
      case "duelResolved": {
        // 点数、胜者来自权威事件；呈现时签面按座位号依序落定。
        if (ev.sides.length < 2) throw new Error("事件消费:duelResolved 至少需要两席");
        if (ev.winnerSeat !== null && !ev.sides.some(({ seat }) => seat === ev.winnerSeat))
          throw new Error(`事件消费:duelResolved.winnerSeat=${ev.winnerSeat} 不在拼点座位中`);
        const sides: DuelSide[] = [...ev.sides]
          .sort((a, b) => a.seat - b.seat)
          .map(({ seat, roll }) => {
            const p = eventSeatPlayer(state.players, seat, "duelResolved.sides.seat");
            return {
              seat,
              playerId: p.id,
              guohao: p.guohao,
              colorIndex: p.colorIndex,
              roll,
            };
          });
        events_.push({
          kind: "duelSigns",
          sides,
          winnerSeat: ev.winnerSeat,
          ...(ev.seat === null ? { forVictory: true } : {}),
        });
        if (cardCue !== undefined) events_.push(cardCue);
        break;
      }
      case "skillChoiceAnswered": {
        const seat = eventSeat(state.players, ev);
        const owner = guohaoOf(state, seat);
        const skill = skillById(ev.skillId).name;
        let text = `${owner}暂不发「${skill}」`;
        if (ev.targetSeat !== null) {
          if (ev.skipTurns === null) throw new Error("技能发动事件缺少目标跳过回合数");
          const target = eventSeatPlayer(state.players, ev.targetSeat, ev.kind);
          text = `${owner}发动「${skill}」 · ${target.guohao}待跳过 ${ev.skipTurns} 回合`;
        }
        events_.push(textFloaterAtTile(state, seat, text, tokens[seat].position));
        break;
      }
      case "staminaChanged": {
        const seat = eventSeat(state.players, ev);
        if (ev.delta === 0) break;
        const before = staminaBySeat[seat];
        const after = before + ev.delta;
        staminaBySeat[seat] = after;
        const cashCoversSupply =
          ev.reason === "supply" &&
          events.some(
            (cash) =>
              cash.kind === "cashChanged" &&
              cash.reason === "supply" &&
              cash.delta > 0 &&
              cash.seat === seat &&
              cash.round === ev.round &&
              cash.turn === ev.turn,
          );
        const sound =
          ev.depletes || cashCoversSupply
            ? undefined
            : ev.delta < 0
              ? "staminaHit"
              : "staminaRecover";
        const guohao = guohaoOf(state, seat);
        const text =
          ev.reason === "rest"
            ? `${guohao}休整期满 · 体力 ${before} → ${after}`
            : ev.depletes
              ? `${guohao}体力 ${before} → ${after}`
              : `体力 ${signed(ev.delta)}`;
        events_.push(textFloaterAtTile(state, seat, text, tokens[seat].position, sound));
        break;
      }
      case "exhaustionResolved": {
        const seat = eventSeat(state.players, ev);
        const { x, y } = playerAnchor(state, seat);
        events_.push({
          kind: "staminaExhausted",
          x,
          y,
          text: exhaustionTextOf(state, ev),
          citySound: ev.strongestImpact === null ? null : CITY_DAMAGE_SOUND[ev.strongestImpact],
        });
        break;
      }
      case "jinnangDrawn": {
        const seat = eventSeat(state.players, ev);
        const ownDraw = seat === selfSeat;
        const text = `获锦囊一封${ev.count > 1 ? ` ×${ev.count}` : ""}`;
        if (ev.reason === "turnStart") {
          if (ownDraw) events_.push(drawSound);
          events_.push(textFloater(state, seat, text));
        } else if (ev.reason === "cityPassed") {
          passedCityDraws.push({
            seat,
            cue: {
              tileIndex: ev.tileIndex,
              cityName: board.at(ev.tileIndex).name,
              count: ev.count,
              audible: ownDraw && !passedCityDraws.some(({ cue }) => cue.audible),
            },
          });
        } else {
          // 到达己城仍沿用行军摸牌声。行军未在此批报告实际摸牌时，沿用城格反馈。
          if (ownDraw && !arrivalDrawCovered) events_.push(drawSound);
          if (
            arrivalReport === null ||
            !sameMarchArrival(arrivalReport, { seat, turn: ev.turn, tileIndex: ev.tileIndex }) ||
            arrivalReport.cards === 0
          ) {
            events_.push(textFloaterAtTile(state, seat, text, ev.tileIndex));
          }
        }
        break;
      }
      case "jinnangReshuffled": {
        // 洗回宣告走 fx 面(引擎不推浮字):单机/联机各端同见,文案与战报同口径
        const seat = eventSeat(state.players, ev);
        events_.push(textFloater(state, seat, `弃牌堆 ${ev.count} 张洗回牌库`));
        break;
      }
      case "jinnangExhausted": {
        // 牌库弃堆双空落空宣告(#588):文案浮字锚抽牌者——自引擎浮字死通道迁 fx 面,
        // 单机/联机同见,rules 06「锦囊已空」玩家可见口径由此成立
        events_.push(textFloater(state, eventSeat(state.players, ev), "锦囊已空"));
        break;
      }
      case "turnSkipped": {
        events_.push(textFloater(state, eventSeat(state.players, ev), "被跳过一回合"));
        break;
      }
      case "turnStarted":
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
    const readout = cursors.citySettlement.readout;
    if (readout === previousSettlement) continue;
    hasSettlementInBatch = readout !== null;
    const receipt = { kind: "citySettlement", readout } as const;
    // 终局拼点开始时，本轮守城收益已经结清。
    const victoryDuel =
      ev.kind === "gameOver"
        ? events_.findIndex((event) => event.kind === "duelSigns" && event.forVictory)
        : -1;
    if (victoryDuel < 0) events_.push(receipt);
    else events_.splice(victoryDuel, 0, receipt);
  }
  showUnpairedDraws(passedCityDraws);
  return events_;
}

/** 行军锚定(present 前、sync 渲染前调用):把 tokenMoved 烤好的 keyframes 直传
 *  sink 锚定 marchBegin(不变量①:出发槽位和逐帧坐标随表现事件走,播放期
 *  零引擎读取;合并批多段行军各持各的序列)。开批语义(#609 单写者):每轮调用
 *  = 一个锚定批——批内同 id 重复锚定 = 同会话追加段(段队列);此前在途的同 id
 *  会话 = 跨批顶替对象;判据 = 批到达序(ADR-0029 §2)。 */
export function anchorMarches(events: PresentationEvent[], sink: FxSink): void {
  openMarchBatch();
  for (const ev of events) {
    if (ev.kind === "tokenMoved") sink.marchBegin(ev.playerId, ev.keyframes, ev.start);
  }
}
