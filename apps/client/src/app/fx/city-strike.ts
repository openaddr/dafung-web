import { tileIndexOfProperty, type Board } from "@dafung/core/engine/board";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import type { BoardAnchor } from "@app/components/board/board-viewport";
import { cityFireState, shieldExpiryText } from "@app/components/board/city-scene";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { CityDamageImpact, CityDamageOrigin } from "@dafung/core/engine/city-damage";
import type { CityBurning, CityShield } from "@dafung/core/engine/model";
import type { HoldingRecord } from "@dafung/core/engine/player-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import { pawnDiameter, tokenSlotOffset } from "@app/components/board/pawn-geometry";
import type {
  CapitalSupply,
  CityDamageSound,
  CityPurchase,
  LevyPayment,
  SellerCash,
} from "./presentation";
import type { PublicCardsCue } from "./public-cards";
import { nextReceiptIndex } from "./settlement-receipt";

type Tokens = readonly Pick<
  SeatPresentationState["players"][number],
  "id" | "position" | "isBankrupt"
>[];

/** 只在提取事件或静摆活窗时读取棋子槽位。 */
export function tokenAnchorOf(tokens: Tokens, seat: number) {
  const token = eventSeatPlayer(tokens, seat, "出牌棋子");
  return { tileIndex: token.position, offset: tokenSlotOffset(tokens, token) };
}

export interface CardLine {
  from: BoardAnchor;
  to: BoardAnchor;
}

/** 同一原牌的空心指向与生效实线共用端点。自用牌只亮来源，拆牌线另由判词给出。 */
export function cardAimOf(
  board: Board,
  tokens: Tokens,
  { root, targets, sourceTileIndex }: Exclude<PublicCardsCue["table"], { kind: "inspection" }>,
) {
  const radius = (tile: number) => {
    const count = tokens.filter((p) => !p.isBankrupt && p.position === tile).length;
    return pawnDiameter(count) / 2;
  };
  const from = tokenAnchorOf(tokens, root.seat);
  const seats = targets.kind === "seat" ? targets.ids.filter((seat) => seat !== root.seat) : [];
  const tiles =
    targets.kind === "seat"
      ? seats.map((seat) => tokens[seat].position)
      : targets.fireWall
        ? [targets.fireWall.sourceTileIndex]
        : targets.ids;
  return {
    from,
    radius: radius(sourceTileIndex),
    seatRadii: targets.kind === "seat" ? tiles.map(radius) : null,
    nearby: tiles.every((tile) => board.distance(sourceTileIndex, tile) <= 1),
    lines: tiles.map((tileIndex, index): CardLine => ({
      from,
      to: targets.kind === "seat" ? tokenAnchorOf(tokens, seats[index]) : { tileIndex },
    })),
  };
}

export type CardAim = ReturnType<typeof cardAimOf>;

/** 同局每张原牌一个对象。应答、恢复与实扣沿用原牌，连发同名牌重新分配。 */
export interface CityStrike {
  turn: number;
  seat: number;
  cardId: string | null;
  guohao: string;
  cityName: string;
  tileIndex: number;
  aim?: CardAim;
  /** 亮棋、飞牌期间沿用声明中的读数范围，落线时才展开目标环和火路。 */
  readoutTiles?: readonly number[];
  /** 实际命中城与原牌公布的火源可以不同。 */
  fireSource?: Pick<CityStrike, "cityName" | "tileIndex" | "aim"> & { turn: number };
  from: BoardAnchor;
  nearby: boolean;
}

export interface StrikeReward {
  seat: number;
  playerId: string;
  guohao: string;
  amount: number;
  cashBefore: number;
  cashAfter: number;
}

interface StrikeChange {
  /** 下一笔尚未揭晓时，快查仍读这笔之前的持有期和伤害榜。 */
  beforeHolding?: HoldingRecord;
  sourceSeat: number | null;
  owner: number;
  ownerColorIndex: number;
  ownerGuohao: string;
  impact: CityDamageImpact | null;
  restored: number;
  rankingCleared: boolean;
  beforeShield: number;
  shield: number;
  /** 退盾前后可能属于不同批次，播到本笔时才切换到期说明。 */
  beforeShieldBatches?: CityShield | null;
  shieldBatches?: CityShield | null;
  shieldLoss: number;
  defenseLoss: number;
  trendBonus?: number;
  /** 空城计实际生效，包含原有 1 点、实扣为零。 */
  protected?: boolean;
  sound: CityDamageSound | null;
  takeover: ReturnType<typeof cityTakeover> | null;
  capitalLoss: { amount: number; cashAfter: number; toTreasury: boolean } | null;
  rewards: StrikeReward[];
}

/** 布防、到期不改变防御值，回执保留本笔当时的读数。 */
export type StrikeLoss = StrikeChange &
  (
    | {
        origin: CityDamageOrigin | "upgrade" | "restore";
        beforeBurning: CityBurning | null;
        burning: CityBurning | null;
        beforeLevel: number;
        level: number;
        beforeDefense: number;
        defense: number;
      }
    | ({
        defense: number;
        beforeLevel?: never;
        level?: never;
        beforeBurning?: never;
      } & ({ origin: "fortify"; shieldBatches: CityShield } | { origin: "expired" }))
    | { origin: "purify"; beforeLevel?: never; level?: never; beforeBurning: CityBurning }
  );

interface StrikeCity {
  strike: CityStrike;
  loss: StrikeLoss;
}

/** 同一张火烧连营、同回合的燃烧结算或同席护盾到期。城市保持权威结算次序。 */
export interface StrikeGroup {
  cities: StrikeCity[];
  rewards: StrikeReward[];
}

export interface StrikeResult {
  turn: number;
  group?: StrikeGroup;
  kind: "strikeResult";
  strike: CityStrike;
  /** 权威批中发布判词或城损的位置，用于关联同次播报。 */
  eventIndex: number;
  loss: StrikeLoss | null;
}

export interface StrikeFrame {
  group?: StrikeGroup;
  /** 查阅、追平或减少动态效果时，保留结果，不补演过程。 */
  aligned?: boolean;
  strike: CityStrike;
  stage:
    | "source"
    | "card"
    | "target"
    | "shield"
    | "defense"
    | "lowered"
    | "rebuilt"
    | "vacated"
    | "taken"
    | "capitalBreach"
    | "retained"
    | "upgrade"
    | "restore"
    | "fortify"
    | "expired"
    | "purify"
    | "paid"
    | "voided";
  loss: StrikeLoss | null;
}

export function strikeOf(
  state: SeatPresentationState,
  { table, turn }: PublicCardsCue,
  aim: CardAim,
): CityStrike {
  if (table.kind === "inspection" || table.targets.kind !== "city")
    throw new Error("攻城牌缺少目标城");
  const { ids, fireWall } = table.targets;
  if (!fireWall && ids.length !== 1) throw new Error("攻城牌缺少唯一目标城");
  const { seat } = table.root;
  const cardId = table.kind === "skill" ? table.root.skillId : table.root.cardId;
  const tileIndex = fireWall === undefined ? ids[0] : fireWall.sourceTileIndex;
  return { ...cityAction(state, turn, seat, tileIndex, cardId, aim), readoutTiles: ids };
}

function cityAction(
  state: SeatPresentationState,
  turn: number,
  seat: number,
  tileIndex: number,
  cardId: string | null,
  aim?: CardAim,
): CityStrike {
  return {
    turn,
    seat,
    cardId,
    tileIndex,
    guohao: state.players[seat].guohao,
    cityName: state.board.at(tileIndex).name,
    ...(aim ? { from: aim.from, nearby: aim.nearby, aim } : { from: { tileIndex }, nearby: true }),
  };
}

/** 非出牌的变化只作用于城格，不从当前棋子位置补画指示线。 */
export function localStrike(
  state: SeatPresentationState,
  seat: number,
  { propertyId, turn }: { propertyId: string; turn: number },
) {
  const tile = tileIndexOfProperty(state.board, propertyId);
  return cityAction(state, turn, seat, tile, null);
}

/** 批首与此前逐笔回执提供当时的防御值和已经从批末消失的盾到期点。 */
export function cityStatusBefore(
  previous: SeatPresentationState["players"] | null | undefined,
  events: readonly GameEvent[],
  index: number,
  owner: number,
  propertyId: string,
) {
  let city = previous?.[owner].properties.find((holding) => holding.propertyId === propertyId);
  let shield: CityShield | null | undefined = city?.shield;
  let defense = city?.defense;
  for (let i = 0; i < index; i++) {
    const event = events[i];
    if (
      event.kind === "assetTransferred" &&
      event.toSeat === owner &&
      event.propertyId === propertyId
    ) {
      if (!event.holding) throw new Error(`接城缺少持有记录：${propertyId}`);
      city = event.holding;
      defense = event.holding.defense;
      shield = event.holding.shield;
    }
    if (event.seat !== owner || !("propertyId" in event) || event.propertyId !== propertyId)
      continue;
    if (event.kind === "propertyDamaged" || event.kind === "propertyShieldChanged")
      shield = event.shield;
    if (event.kind === "propertyDamaged" || event.kind === "propertyDefenseRestored")
      defense = event.defense;
    if (city && event.kind === "propertyDamaged")
      city = {
        ...city,
        level: event.level,
        burning: event.burning,
        damageRanking: event.damageRanking,
      };
    if (city && event.kind === "propertyDefenseRestored" && event.damageRanking !== undefined)
      city = { ...city, damageRanking: event.damageRanking };
    if (city && event.kind === "propertyBurningChanged") city = { ...city, burning: event.burning };
    if (
      event.kind === "propertyUpgraded" ||
      event.kind === "capitalSelected" ||
      event.kind === "propertyBought"
    ) {
      city = event.holding;
      shield = city.shield;
      defense = event.holding.defense;
    }
  }
  // 首份摘要没有批首资料。下一次改防的前值就是这笔布防时的值。
  if (defense === undefined && events[index].kind === "propertyShieldChanged") {
    for (let i = index + 1; i < events.length; i++) {
      const event = events[i];
      if (event.seat !== owner || !("propertyId" in event) || event.propertyId !== propertyId)
        continue;
      if (event.kind === "propertyDamaged") return { shield, defense: event.previousDefense };
      if (event.kind === "propertyDefenseRestored")
        return { shield, defense: event.defense - event.delta };
      if (event.kind === "propertyUpgraded") return { shield, defense: event.previous.defense };
    }
  }
  const beforeHolding =
    city && defense !== undefined
      ? { ...city, defense, shield: shield === null ? undefined : shield }
      : undefined;
  return { shield, defense, beforeHolding };
}

export function cityStatusChange(
  state: SeatPresentationState,
  event: Extract<GameEvent, { kind: "propertyShieldChanged" | "propertyBurningChanged" }>,
  eventIndex: number,
  card: CityStrike | null,
  before: ReturnType<typeof cityStatusBefore>,
): StrikeResult & { loss: StrikeLoss } {
  const owner = eventSeat(state.players, event);
  const { propertyId } = event;
  const expired = event.kind === "propertyShieldChanged" && event.reason === "expired";
  const strike = expired ? localStrike(state, owner, event) : card;
  if (strike === null || state.board.at(strike.tileIndex).propertyId !== propertyId)
    throw new Error(`城况回执与目标不符：${propertyId}`);
  let change;
  if (event.kind === "propertyBurningChanged") {
    if (strike.cardId !== "净化" || event.burning !== null)
      throw new Error(`净化缺少原牌或原燃烧：${propertyId}`);
    const points = shieldPointsOf(before.shield);
    change = {
      origin: "purify" as const,
      beforeBurning: event.cleared,
      beforeShield: points,
      shield: points,
      shieldBatches: before.shield,
    };
  } else {
    const { amount, reason } = event;
    const granted = reason === "granted";
    const points = shieldPointsOf(event.shield);
    // 只有摘要且整批防御未变时，批末仍是同一个数值。
    const defense =
      before.defense === undefined
        ? state.players[owner].properties.find((holding) => holding.propertyId === propertyId)
            ?.defense
        : before.defense;
    if (
      reason === "ownershipChanged" ||
      defense === undefined ||
      (granted && strike.cardId !== "布防") ||
      strike.seat !== owner ||
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      !Number.isSafeInteger(points) ||
      (granted && points < amount)
    )
      throw new Error(`护盾回执与原牌或读数不符：${propertyId}`);
    change = {
      ...(granted
        ? { origin: "fortify" as const, shieldBatches: event.shield }
        : { origin: "expired" as const, shieldBatches: event.shield }),
      defense,
      beforeShield: granted ? points - amount : points + amount,
      shield: points,
    };
  }
  return {
    kind: "strikeResult",
    turn: event.turn,
    eventIndex,
    strike,
    loss: {
      ...change,
      beforeHolding: before.beforeHolding,
      beforeShieldBatches: before.shield,
      sourceSeat: expired ? null : strike.seat,
      owner,
      ownerColorIndex: state.players[owner].colorIndex,
      ownerGuohao: state.players[owner].guohao,
      impact: null,
      restored: 0,
      rankingCleared: false,
      shieldLoss: 0,
      defenseLoss: 0,
      sound: null,
      takeover: null,
      capitalLoss: null,
      rewards: [],
    },
  };
}

/** 升级前值不能由新等级的上限还原。修复用本笔实补量，不计算整批差额。 */
export function cityImprovement(
  state: SeatPresentationState,
  event: Extract<GameEvent, { kind: "propertyDefenseRestored" | "propertyUpgraded" }>,
  eventIndex: number,
  card: CityStrike | null,
  beforeStatus: ReturnType<typeof cityStatusBefore>,
): StrikeResult {
  const owner = eventSeat(state.players, event);
  const strike = card === null ? localStrike(state, owner, event) : card;
  const upgrade = event.kind === "propertyUpgraded";
  const { level, defense, burning } = upgrade ? event.holding : event;
  const batches = upgrade ? event.holding.shield : beforeStatus.shield;
  const shield = upgrade ? shieldPointsOf(batches) : event.shieldPoints;
  const before = upgrade ? event.previous : { level, defense: defense - event.delta, burning };
  if (
    state.board.at(strike.tileIndex).propertyId !== event.propertyId ||
    ![level, defense, before.level, before.defense, shield].every(Number.isSafeInteger)
  )
    throw new Error(`城况回执缺少目标或读数：${event.propertyId}`);
  return {
    kind: "strikeResult",
    turn: event.turn,
    strike,
    eventIndex,
    loss: {
      beforeHolding: beforeStatus.beforeHolding,
      sourceSeat: strike.seat,
      owner,
      ownerColorIndex: state.players[owner].colorIndex,
      ownerGuohao: state.players[owner].guohao,
      impact: null,
      origin: upgrade ? "upgrade" : "restore",
      beforeLevel: before.level,
      beforeDefense: before.defense,
      beforeShield: shield,
      beforeShieldBatches: batches,
      shieldBatches: batches,
      beforeBurning: before.burning,
      level,
      defense,
      shield,
      burning,
      restored: upgrade ? 0 : event.delta,
      rankingCleared: !upgrade && event.damageRanking?.length === 0,
      shieldLoss: 0,
      defenseLoss: 0,
      sound: null,
      takeover: null,
      capitalLoss: null,
      rewards: [],
    },
  };
}

type Hit = Extract<GameEvent, { kind: "propertyDamaged" }>;

/** 只认本击之前的公开保城回执。无来源须显式为 null，不能借用行动席或城主。 */
export function cityHit(state: SeatPresentationState, hit: Hit, prior: BroadcastEvent | undefined) {
  if (hit.sourceSeat !== null) eventSeatPlayer(state.players, hit.sourceSeat, "城池伤害来源");
  const saved = prior?.kind === "skillFired" && prior.skillId === "kongchengji";
  if (
    saved &&
    (prior.turn !== hit.turn || prior.seat !== hit.seat || prior.propertyId !== hit.propertyId)
  )
    throw new Error("空城计与城损回执的回合、城主或城池不符");
  return { ...hit, protected: saved };
}

export type CityDamage = ReturnType<typeof cityHit>;

/** 失银技能可能在同批改变余额，只认扣款当时的回执。 */
export function recordCapitalLoss(
  loss: StrikeLoss,
  { seat, cityCashLoss, delta }: Extract<GameEvent, { kind: "cashChanged" }>,
) {
  if (
    loss.impact !== "capitalBreached" ||
    loss.owner !== seat ||
    loss.capitalLoss !== null ||
    !cityCashLoss ||
    !Number.isSafeInteger(cityCashLoss.cashAfter) ||
    !Number.isSafeInteger(delta) ||
    delta >= 0
  )
    throw new Error("都城攻陷实扣回执与城损不符");
  const { cashAfter, toTreasury } = cityCashLoss;
  loss.capitalLoss = { amount: -delta, cashAfter, toTreasury };
}

/** 最后一击与接城人不同时才并列双方的累计伤害。误伤等未上榜的来源没有分值。 */
export interface CityDecision {
  reason: "同分先达到" | "累计伤害最高";
  ownerDamage: number;
  sourceDamage: number | null;
}

/** 接城人和判据只认交割，累计数只认最后一击后的公开伤害榜。 */
export function cityTakeover(
  state: SeatPresentationState,
  hit: Hit,
  transfer: GameEvent | undefined,
) {
  if (
    transfer?.kind !== "assetTransferred" ||
    transfer.conquest !== hit.origin ||
    transfer.seat !== hit.seat ||
    transfer.propertyId !== hit.propertyId
  )
    throw new Error(`攻陷缺少归属回执：${hit.propertyId}`);
  const { toSeat, holding, succession } = transfer;
  if (succession === "unowned" && toSeat === null && holding === null)
    return {
      toSeat,
      ownerColorIndex: null,
      ownerGuohao: null,
      level: null,
      defense: null,
      reason: "无人符合接城条件",
      decision: null,
    } as const;
  if (
    toSeat === null ||
    holding === null ||
    holding.propertyId !== hit.propertyId ||
    (succession !== "highestDamage" && succession !== "firstToReach")
  )
    throw new Error(`攻陷缺少接城依据：${hit.propertyId}`);
  const { guohao, colorIndex } = eventSeatPlayer(state.players, toSeat, "攻陷接城");
  const reason = succession === "firstToReach" ? "同分先达到" : "累计伤害最高";
  let decision: CityDecision | null = null;
  if (hit.sourceSeat !== toSeat) {
    const owner = hit.damageRanking.find(({ seat }) => seat === toSeat);
    if (!owner) throw new Error(`伤害榜缺少接城人：${hit.propertyId}`);
    const source = hit.damageRanking.find(({ seat }) => seat === hit.sourceSeat);
    decision = {
      reason,
      ownerDamage: owner.damage,
      sourceDamage: source === undefined ? null : source.damage,
    };
  }
  return {
    toSeat,
    ownerColorIndex: colorIndex,
    ownerGuohao: guohao,
    level: holding.level,
    defense: holding.defense,
    reason,
    decision,
  } as const;
}

/** 同一城的奖励按实收席合计。保留首笔前值，避免把中途技能收益算进城池奖励。 */
export function addStrikeReward(
  state: SeatPresentationState,
  loss: StrikeLoss,
  event: Extract<GameEvent, { kind: "cashChanged" }>,
) {
  const { cityReward, delta } = event;
  if (
    !cityReward ||
    !Number.isSafeInteger(cityReward.cashAfter) ||
    !Number.isSafeInteger(delta) ||
    delta <= 0
  )
    throw new Error("攻城奖励缺少实收金额");
  const seat = eventSeat(state.players, event);
  const { id, guohao } = state.players[seat];
  addReward(loss.rewards, {
    seat,
    playerId: id,
    guohao,
    amount: delta,
    cashBefore: cityReward.cashAfter - delta,
    cashAfter: cityReward.cashAfter,
  });
}

export function addReward(rewards: StrikeReward[], payment: StrikeReward) {
  const prior = rewards.find((reward) => reward.seat === payment.seat);
  if (prior) {
    prior.amount += payment.amount;
    prior.cashAfter = payment.cashAfter;
  } else rewards.push({ ...payment });
}

export function strikeLoss(
  state: SeatPresentationState,
  strike: CityStrike,
  hit: CityDamage,
  events: readonly GameEvent[],
  eventIndex: number,
  sound: CityDamageSound | null,
): StrikeLoss {
  if (hit.seat === null || state.board.at(strike.tileIndex).propertyId !== hit.propertyId)
    throw new Error("攻城实扣与公布目标不符");
  const shield = shieldPointsOf(hit.shield);
  const { previousLevel, previousDefense, defense, level, shieldLoss, defenseLoss } = hit;
  if (
    ![previousLevel, previousDefense, defense, level, shield, shieldLoss, defenseLoss].every(
      Number.isSafeInteger,
    )
  )
    throw new Error(`攻城缺少城况或实扣：${hit.propertyId}`);
  const takeover = hit.impact === "conquest" ? cityTakeover(state, hit, events[eventIndex]) : null;
  if (hit.origin === "jinnang" && defenseLoss > 0 && hit.impact !== "capitalBreached") {
    const payment = events[nextReceiptIndex(events, eventIndex)];
    if (
      payment?.kind !== "cashChanged" ||
      payment.reason !== "city-damage" ||
      payment.cityReward?.propertyId !== hit.propertyId ||
      payment.seat !== strike.seat
    )
      throw new Error(`攻城缺少即时奖励回执：${hit.propertyId}`);
  }
  return {
    sourceSeat: hit.sourceSeat,
    owner: hit.seat,
    ownerColorIndex: state.players[hit.seat].colorIndex,
    ownerGuohao: state.players[hit.seat].guohao,
    protected: hit.protected,
    trendBonus: hit.trendBonus,
    impact: hit.impact,
    origin: hit.origin,
    restored: 0,
    rankingCleared: false,
    beforeBurning: hit.previousBurning,
    sound,
    burning: hit.burning,
    beforeLevel: previousLevel,
    level,
    beforeDefense: previousDefense,
    defense,
    beforeShield: shield + shieldLoss,
    shieldBatches: hit.shield,
    shield,
    shieldLoss,
    defenseLoss,
    takeover,
    capitalLoss: null,
    rewards: [],
  };
}

export interface CityIncome {
  kind: "cityIncome";
  turn: number;
  round: number;
  complete: boolean;
  rewards: StrikeReward[];
}

export type PendingPayment = StrikeResult | CityIncome | SellerCash | LevyPayment;

export interface StrikePlayback {
  pending: readonly PendingPayment[];
  /** 后一笔被先查阅时，前一笔的起始余额需要计入已经揭晓的实收。 */
  inspected?: WeakMap<PendingPayment, ReadonlyMap<number, number>>;
  income?: CityIncome;
  frame: StrikeFrame | null;
}

/** 同拍退盾、扣防。轮到一座城破防时，前面的城已落定，后面的仍停在见底拍。 */
export function strikeFrames(frame: StrikeFrame): StrikeFrame[] {
  const { group, stage } = frame;
  if (!group) return [frame];
  const focus = group.cities.findIndex(({ strike }) => strike === frame.strike);
  return group.cities.map(({ strike, loss }, index) => {
    if (
      stage === "paid" ||
      stage === "shield" ||
      stage === "defense" ||
      stage === "expired" ||
      index === focus
    )
      return { strike, loss, stage, aligned: frame.aligned };
    return { strike, loss, stage: index < focus ? "paid" : "defense", aligned: true };
  });
}

export function ownFire({ loss }: StrikeFrame) {
  return (
    (loss?.origin === "fireWall" || loss?.origin === "burning") && loss.sourceSeat === loss.owner
  );
}

/** 先按结算次序确定每城已揭晓的结果，再让误伤的己城优先占位。 */
export function strikeReceiptFrames(frame: StrikeFrame) {
  return strikeFrames(frame).sort((a, b) => Number(ownFire(b)) - Number(ownFire(a)));
}

export function pendingCities(item: StrikePlayback["pending"][number]): StrikeCity[] {
  if (item.kind !== "strikeResult") return [];
  if (item.group) return item.group.cities;
  return item.loss === null ? [] : [{ strike: item.strike, loss: item.loss }];
}

/** 前台只遮住尚未揭晓的读数。当前对局、决策和查询始终由座位副本提供。 */
export function strikePlaque(
  { pending, frame }: StrikePlayback,
  tile: number,
  locatedSeat?: number,
) {
  const cities = pending.flatMap(pendingCities).filter(({ strike }) => strike.tileIndex === tile);
  const first = cities[0];
  if (!first) return null;
  const frames = frame === null ? [] : strikeFrames(frame);
  const revealed = frames.some(({ strike, loss }) => strike === first.strike && loss !== null);
  const shownShield = revealed ? first.loss.shield : first.loss.beforeShield;
  const batches = revealed ? first.loss.shieldBatches : first.loss.beforeShieldBatches;
  const shieldExpiry = batches == null ? null : shieldExpiryText(batches, first.loss.ownerGuohao);
  const previousFire = cities.find(({ loss }) => loss.beforeBurning !== undefined)?.loss
    .beforeBurning;
  const result = cities.find(
    (item): item is StrikeCity & { loss: Extract<StrikeLoss, { level: number }> } =>
      item.loss.beforeLevel !== undefined,
  );
  if (!result)
    return {
      shieldExpiry,
      shieldPoints: shownShield,
      ...(previousFire && cityFireState(previousFire)),
    };
  const city = frames.find(({ strike }) => strike === result.strike);
  const { beforeLevel, beforeDefense, defenseLoss, level, defense, shield } = result.loss;
  const stage = city?.stage;
  // 同批先退盾，无盾城等扣防拍才消耗旧火。
  const waiting =
    stage === "shield" && result.loss.origin === "burning" && result.loss.shieldLoss === 0;
  // 有城损回执时必有命中前的火势，更早的净化也须等落线后才熄火。
  const fire = city && city.loss !== null && !waiting ? result.loss.burning : previousFire!;
  const marks = {
    shieldExpiry,
    ...((result.loss.impact === "capitalBreached" || result.loss.rankingCleared) && {
      isCapital: true,
    }),
    ownerColorIndex: result.loss.ownerColorIndex,
    ownerGuohao: result.loss.ownerGuohao,
    // 定位与读屏保留原主到接城拍，不能先按批末副本圈出新主的城。
    isSeatHolding: result.loss.owner === locatedSeat,
    ...cityFireState(fire),
  };
  switch (stage) {
    case "taken":
    case "retained":
    case "paid": {
      const { takeover } = result.loss;
      if (takeover === null) return { ...marks, level, defense, shieldPoints: shield };
      const { ownerColorIndex, ownerGuohao } = takeover;
      return {
        ...marks,
        ownerColorIndex,
        ownerGuohao,
        isSeatHolding: takeover.toSeat === locatedSeat,
        level: takeover.level,
        defense: takeover.defense,
        shieldPoints: 0,
      };
    }
    case "shield":
      return { ...marks, level: beforeLevel, defense: beforeDefense, shieldPoints: shield };
    case "defense":
    case "vacated":
    case "capitalBreach":
      return {
        ...marks,
        level: beforeLevel,
        defense: beforeDefense - defenseLoss,
        shieldPoints: shield,
      };
    case "lowered":
      return { ...marks, level, defense: 0, shieldPoints: shield };
    case "upgrade":
    case "restore":
    case "rebuilt":
      return { ...marks, level, defense, shieldPoints: shield };
    default:
      return { ...marks, level: beforeLevel, defense: beforeDefense, shieldPoints: shownShield };
  }
}

/** 城况、当前伤害榜、回执与名下城池一起揭晓，收款仍等铜钱抵达。 */
export function strikeRevealed({ stage, loss }: StrikeFrame, grouped: boolean) {
  if (!loss) return false;
  if (stage === "paid" || stage === "rebuilt" || stage === "taken" || stage === "retained")
    return true;
  if (grouped) return stage === "defense" && (loss.impact === "hit" || loss.impact === null);
  return (
    stage === "capitalBreach" ||
    (stage === "defense" && loss.takeover === null && loss.level === loss.beforeLevel)
  );
}

/** 第一笔尚未揭晓的变化前，已含同城此前每击。合批与跨批都按待播次序取值。 */
export function pendingHoldings({ pending, frame }: StrikePlayback) {
  const before = new Map<string, { seat: number; holding: HoldingRecord }>();
  const shown = frame === null ? [] : strikeFrames(frame);
  for (const item of pending) {
    for (const { strike, loss } of pendingCities(item)) {
      const city = shown.find((entry) => entry.strike === strike);
      if (city && strikeRevealed(city, frame?.group !== undefined)) continue;
      const holding = loss.beforeHolding;
      if (!holding) throw new Error(`缺少揭晓前的持有记录：${strike.cityName}`);
      if (!before.has(holding.propertyId))
        before.set(holding.propertyId, { seat: loss.owner, holding });
    }
  }
  return before;
}

export function pendingStrikeCash(
  { pending, frame, income, inspected }: StrikePlayback,
  seat: number,
  supply?: CapitalSupply,
  purchase?: CityPurchase,
): number | null {
  // 购地前仍可有攻城入账，购地后的燃烧与守城收益不能提前带出扣款。
  const landing = supply && (!purchase || supply.turn < purchase.turn) ? supply : purchase;
  for (const item of pending) {
    const shown = (before: number) => {
      const amount = inspected?.get(item)?.get(seat);
      // 先看后续扣款时，若这笔钱来自尚未到账的前一笔，仍待交割，避免显出负数。
      return amount === undefined || before + amount < 0 ? before : before + amount;
    };
    if (
      landing &&
      (landing.turn < item.turn ||
        (landing.turn === item.turn &&
          (item.kind === "cityIncome" ||
            (item.kind === "strikeResult" && item.loss?.origin === "burning"))))
    )
      return landing.cashBefore;
    if (item.kind === "levy") {
      const before = item.balances.get(seat);
      if (before !== undefined) return shown(before);
      continue;
    }
    if (item.kind === "treasureTraded" || item.kind === "sellerChange") {
      if (item.kind === "treasureTraded" && item.buyerSeat === seat)
        return shown(item.buyerCashBefore);
      if (item.sellerSeat === seat)
        return shown(
          item.kind === "sellerChange" ? item.cashBefore : item.sellerCashAfter - item.price,
        );
      continue;
    }
    if (item.kind === "cityIncome") {
      // 玩家查阅过本轮的一部分。其余回执等到末笔再揭晓，已公开的余额保留。
      if (income?.round === item.round) {
        const paid = income.rewards.find((entry) => entry.seat === seat);
        if (paid) return shown(paid.cashAfter);
      }
      const reward = item.rewards.find((entry) => entry.seat === seat);
      if (reward) return shown(reward.cashBefore);
      continue;
    }
    // 取这席第一笔收支。若先得奖再失守，实扣后的余额已含前城奖励。
    // 保旗拍只报实扣，整批归账时再显示余额，避免提前入账或从旧余额扣出负数。
    for (const { strike, loss } of pendingCities(item)) {
      if (loss.owner === seat && loss.capitalLoss !== null) {
        const { amount, cashAfter } = loss.capitalLoss;
        const current = frame && strikeFrames(frame).find((city) => city.strike === strike);
        if (current?.stage === "retained" || current?.stage === "paid") return shown(cashAfter);
        return shown(cashAfter + amount);
      }
      const reward = loss.rewards.find((item) => item.seat === seat);
      if (reward) return shown(reward.cashBefore);
    }
  }
  return landing ? landing.cashBefore : null;
}

export interface StrikeCashReceipt {
  delta: number;
  /** 只有单独揭晓的实扣才与城上的扣银是同一笔。按席净额仍须另显。 */
  capitalLoss?: NonNullable<StrikeLoss["capitalLoss"]>;
}

function capitalDebit(capitalLoss: NonNullable<StrikeLoss["capitalLoss"]>): StrikeCashReceipt {
  return { delta: -capitalLoss.amount, capitalLoss };
}

/** 余额相同也可能既有分奖又有都城失银。按原城序核对本席最后一笔，只合计本拍揭晓的收支。 */
export function strikeCashReceipt(
  frame: StrikeFrame | null,
  seat: number,
  cash: number,
  reduced: boolean,
): StrikeCashReceipt | null {
  if (!frame?.loss || (frame.stage !== "paid" && frame.stage !== "retained")) return null;
  const { group, loss } = frame;
  const rewards = group ? group.rewards : loss.rewards;
  const reward = frame.stage === "paid" && rewards.find((item) => item.seat === seat);
  if (group && frame.stage === "paid") {
    let after: number | null = null;
    let debit: StrikeCashReceipt | null = null;
    for (const { loss } of group.cities) {
      if (loss.owner === seat && loss.capitalLoss !== null) {
        // 先失银再得奖时，正常播放已单独揭晓扣款。查阅、减动或先得奖时两笔一起揭晓。
        if (!reward || after !== null || frame.aligned || reduced)
          debit = capitalDebit(loss.capitalLoss);
        after = loss.capitalLoss.cashAfter;
      }
      const paid = loss.rewards.find((item) => item.seat === seat);
      if (paid) after = paid.cashAfter;
    }
    if (after !== cash) return null;
    if (!reward) return debit;
    return { delta: reward.amount + (debit ? debit.delta : 0) };
  }
  if (reward && reward.cashAfter === cash) return { delta: reward.amount };
  if (loss.owner === seat && loss.capitalLoss !== null && loss.capitalLoss.cashAfter === cash)
    return capitalDebit(loss.capitalLoss);
  return null;
}

/** 正常落线和提前揭晓共用同一笔公开城况，作废牌没有实效。 */
export function cityAidSound({ loss, strike }: StrikeResult) {
  if (loss === null) return null;
  const { origin } = loss;
  if (origin === "restore" && loss.restored > 0) {
    if (strike.cardId === "修缮") return "mend";
    if (strike.cardId === "增援") return "reinforce";
  }
  return origin === "fortify" || origin === "purify" ? origin : null;
}

export function finalStrikeFrame({
  strike,
  loss,
  group,
}: Pick<StrikeResult, "strike" | "loss" | "group">): StrikeFrame {
  if (group) return { strike, loss, group, stage: loss?.origin === "expired" ? "expired" : "paid" };
  if (loss === null) return { strike, loss, stage: "voided" };
  if (loss.beforeLevel === undefined) return { strike, loss, stage: loss.origin };
  if (loss.origin === "upgrade" || loss.origin === "restore")
    return { strike, loss, stage: loss.origin };
  // 空城计或零防都城使单城攻击没有实扣。照常揭晓城况与火势，不等退盾或扣防。
  if (loss.shieldLoss === 0 && loss.defenseLoss === 0) return { strike, loss, stage: "target" };
  if (loss.rewards.length > 0) return { strike, loss, stage: "paid" };
  if (loss.impact === "capitalBreached") return { strike, loss, stage: "retained" };
  if (loss.takeover !== null) return { strike, loss, stage: "taken" };
  if (loss.impact === "demolished") return { strike, loss, stage: "rebuilt" };
  return { strike, loss, stage: loss.defenseLoss > 0 ? "defense" : "shield" };
}
