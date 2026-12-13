import { tileIndexOfProperty, type Board, type BoardPos } from "@dafung/core/engine/board";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { CityDamageImpact, CityDamageOrigin } from "@dafung/core/engine/city-damage";
import type { CityBurning } from "@dafung/core/engine/model";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import { pawnDiameter, tokenSlotOffset } from "@app/components/board/pawn-geometry";
import type { CapitalSupply, CityDamageSound, LevyPayment, SellerCash } from "./presentation";
import type { PublicCardsCue } from "./public-cards";

type Tokens = readonly Pick<
  SeatPresentationState["players"][number],
  "id" | "position" | "isBankrupt"
>[];

/** 只在提取事件或静摆活窗时读取棋子槽位。 */
export function tokenAnchorOf(board: Board, tokens: Tokens, seat: number): BoardPos {
  const token = eventSeatPlayer(tokens, seat, "出牌棋子");
  const center = board.positionOf(token.position);
  const slot = tokenSlotOffset(tokens, token);
  return { x: center.x + slot.x, y: center.y + slot.y };
}

/** 同一原牌的空心指向与生效实线共用端点。自用牌只亮来源，拆牌线另由判词给出。 */
export function cardAimOf(
  board: Board,
  tokens: Tokens,
  { root, targets, sourceTileIndex }: Exclude<PublicCardsCue["table"], { kind: "inspection" }>,
) {
  const radius = (tile: number) => {
    const count = tokens.filter((p) => !p.isBankrupt && p.position === tile).length;
    return pawnDiameter(count > TOKEN_SLOT_OFFSETS.length) / 2;
  };
  const from = tokenAnchorOf(board, tokens, root.seat);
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
    lines: tiles.map((tile, index) => {
      const to =
        targets.kind === "seat"
          ? tokenAnchorOf(board, tokens, seats[index])
          : board.positionOf(tile);
      return { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
    }),
  };
}

export type CardAim = ReturnType<typeof cardAimOf>;

/** 同局每张原牌一个对象。应答、恢复与实扣沿用原牌，连发同名牌重新分配。 */
export interface CityStrike {
  gameId: string;
  seat: number;
  cardId: string | null;
  guohao: string;
  cityName: string;
  tileIndex: number;
  aim?: CardAim;
  /** 实际命中城与原牌公布的火源可以不同。 */
  fireSource?: Pick<CityStrike, "cityName" | "tileIndex" | "aim">;
  from: BoardPos;
  to: BoardPos;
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
  sourceSeat: number | null;
  owner: number;
  ownerColorIndex: number;
  ownerGuohao: string;
  impact: CityDamageImpact | null;
  restored: number;
  rankingCleared: boolean;
  beforeShield: number;
  shield: number;
  shieldLoss: number;
  defenseLoss: number;
  sound: CityDamageSound | null;
  takeover: ReturnType<typeof cityTakeover> | null;
  capitalLoss: { amount: number; cashAfter: number; toTreasury: boolean } | null;
  rewards: StrikeReward[];
}

/** 布防回执只改变护盾。其余读数沿用这座城下一笔待播变化的前值或当前城匾。 */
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
    | { origin: "fortify"; shieldGain: number; beforeLevel?: never; level?: never }
  );

export interface StrikeCity {
  strike: CityStrike;
  loss: StrikeLoss;
}

/** 同一张火烧连营或同一实际回合的到期燃烧。城市保持权威结算次序。 */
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
    | "paid"
    | "voided";
  loss: StrikeLoss | null;
}

export function strikeOf(
  state: SeatPresentationState,
  table: PublicCardsCue["table"],
  aim: CardAim,
): CityStrike {
  if (table.kind === "inspection" || table.targets.kind !== "city")
    throw new Error("攻城牌缺少目标城");
  const { ids, fireWall } = table.targets;
  if (!fireWall && ids.length !== 1) throw new Error("攻城牌缺少唯一目标城");
  const { seat } = table.root;
  const cardId = table.kind === "skill" ? table.root.skillId : table.root.cardId;
  const tileIndex = fireWall === undefined ? ids[0] : fireWall.sourceTileIndex;
  return cityAction(state, seat, tileIndex, cardId, aim);
}

function cityAction(
  state: SeatPresentationState,
  seat: number,
  tileIndex: number,
  cardId: string | null,
  aim?: CardAim,
): CityStrike {
  const to = state.board.positionOf(tileIndex);
  return {
    gameId: state.gameId,
    seat,
    cardId,
    tileIndex,
    guohao: state.players[seat].guohao,
    cityName: state.board.at(tileIndex).name,
    to,
    ...(aim ? { from: aim.from, nearby: aim.nearby, aim } : { from: to, nearby: true }),
  };
}

/** 非出牌的变化只作用于城格，不从当前棋子位置补画指示线。 */
export function localStrike(state: SeatPresentationState, seat: number, propertyId: string) {
  const tile = tileIndexOfProperty(state.board, propertyId);
  return cityAction(state, seat, tile, null);
}

export function cityFortification(
  state: SeatPresentationState,
  event: Extract<GameEvent, { kind: "propertyShieldChanged"; reason: "granted" }>,
  eventIndex: number,
  strike: CityStrike | null,
): StrikeResult {
  const owner = eventSeat(state.players, event);
  const {
    amount,
    shield: { points },
  } = event;
  if (
    strike === null ||
    strike.cardId !== "布防" ||
    strike.seat !== owner ||
    state.board.at(strike.tileIndex).propertyId !== event.propertyId ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(points) ||
    points < amount
  )
    throw new Error(`布防回执与原牌或护盾读数不符：${event.propertyId}`);
  return {
    kind: "strikeResult",
    turn: event.turn,
    eventIndex,
    strike,
    loss: {
      origin: "fortify",
      sourceSeat: strike.seat,
      owner,
      ownerColorIndex: state.players[owner].colorIndex,
      ownerGuohao: state.players[owner].guohao,
      shieldGain: amount,
      beforeShield: points - amount,
      shield: points,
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
  card: CityStrike | null = null,
): StrikeResult {
  const owner = eventSeat(state.players, event);
  const strike = card === null ? localStrike(state, owner, event.propertyId) : card;
  const upgrade = event.kind === "propertyUpgraded";
  const { level, defense, burning } = upgrade ? event.holding : event;
  const shield = upgrade
    ? event.holding.shield === undefined
      ? 0
      : event.holding.shield.points
    : event.shieldPoints;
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
      sourceSeat: strike.seat,
      owner,
      ownerColorIndex: state.players[owner].colorIndex,
      ownerGuohao: state.players[owner].guohao,
      impact: null,
      origin: upgrade ? "upgrade" : "restore",
      beforeLevel: before.level,
      beforeDefense: before.defense,
      beforeShield: shield,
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
  let decision: CityDecision | null = null;
  if (hit.sourceSeat !== toSeat) {
    const owner = hit.damageRanking.find(({ seat }) => seat === toSeat);
    if (!owner) throw new Error(`伤害榜缺少接城人：${hit.propertyId}`);
    const source = hit.damageRanking.find(({ seat }) => seat === hit.sourceSeat);
    decision = {
      reason: succession === "firstToReach" ? "同分先达到" : "累计伤害最高",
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
  hit: Hit,
  events: readonly GameEvent[],
  index: number,
  sound: CityDamageSound | null,
): StrikeLoss {
  if (hit.seat === null || state.board.at(strike.tileIndex).propertyId !== hit.propertyId)
    throw new Error("攻城实扣与公布目标不符");
  const shield = hit.shield === null ? 0 : hit.shield.points;
  const { previousLevel, previousDefense, defense, level, shieldLoss, defenseLoss } = hit;
  if (
    ![previousLevel, previousDefense, defense, level, shield, shieldLoss, defenseLoss].every(
      Number.isSafeInteger,
    )
  )
    throw new Error(`攻城缺少城况或实扣：${hit.propertyId}`);
  const takeover = hit.impact === "conquest" ? cityTakeover(state, hit, events[index + 1]) : null;
  if (hit.origin === "jinnang" && defenseLoss > 0 && hit.impact !== "capitalBreached") {
    const payment = events[index + (takeover === null ? 1 : 2)];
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

export interface StrikePlayback {
  pending: readonly (StrikeResult | CityIncome | SellerCash | LevyPayment)[];
  income?: CityIncome;
  frame: StrikeFrame | null;
}

/** 同拍退盾、扣防。轮到一座城破防时，前面的城已落定，后面的仍停在见底拍。 */
export function strikeFrames(frame: StrikeFrame): StrikeFrame[] {
  const { group, stage } = frame;
  if (!group) return [frame];
  const focus = group.cities.findIndex(({ strike }) => strike === frame.strike);
  return group.cities.map(({ strike, loss }, index) => {
    if (stage === "paid" || stage === "shield" || stage === "defense" || index === focus)
      return { strike, loss, stage, aligned: frame.aligned };
    return { strike, loss, stage: index < focus ? "paid" : "defense", aligned: true };
  });
}

function pendingCities(item: StrikePlayback["pending"][number]): StrikeCity[] {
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
  const beforeShield =
    frame?.strike === first.strike && frame.stage === "fortify"
      ? first.loss.shield
      : first.loss.beforeShield;
  const result = cities.find(
    (item): item is StrikeCity & { loss: Exclude<StrikeLoss, { origin: "fortify" }> } =>
      item.loss.origin !== "fortify",
  );
  if (!result) return { shieldPoints: beforeShield };
  const city = frame && strikeFrames(frame).find(({ strike }) => strike === result.strike);
  const { beforeLevel, beforeDefense, defenseLoss, level, defense, shield } = result.loss;
  const stage = city?.stage;
  const fire = city && city.loss !== null ? result.loss.burning : result.loss.beforeBurning;
  const marks = {
    ...((result.loss.impact === "capitalBreached" || result.loss.rankingCleared) && {
      isCapital: true,
    }),
    ownerColorIndex: result.loss.ownerColorIndex,
    ownerGuohao: result.loss.ownerGuohao,
    // 定位与读屏保留原主到接城拍，不能先按批末副本圈出新主的城。
    isSeatHolding: result.loss.owner === locatedSeat,
    fireMarks: fire === null ? 0 : fire.marks,
    fireProgress: fire === null ? 0 : fire.progress,
  };
  switch (stage) {
    case "vacated":
      return {
        ...marks,
        ownerColorIndex: null,
        level: beforeLevel,
        defense: 0,
        shieldPoints: shield,
      };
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
      return { ...marks, level: beforeLevel, defense: beforeDefense, shieldPoints: beforeShield };
  }
}

/** 座位副本已交割整批城池，只撤回尚未在城匾揭晓的归属变化。 */
export function visibleCityCount({ pending, frame }: StrikePlayback, seat: number, count: number) {
  if (pending.length === 0) return count;
  const shown = frame === null ? [] : strikeFrames(frame);
  for (const item of pending) {
    for (const { strike, loss } of pendingCities(item)) {
      if (loss.takeover === null) continue;
      const city = shown.find((entry) => entry.strike === strike);
      if (city?.stage === "taken" || city?.stage === "paid") continue;
      if (loss.owner === seat) count++;
      if (loss.takeover.toSeat === seat) count--;
    }
  }
  return count;
}

export function pendingStrikeCash(
  { pending, frame, income }: StrikePlayback,
  seat: number,
  supply?: CapitalSupply,
): number | null {
  for (const item of pending) {
    if (
      supply &&
      (supply.turn < item.turn ||
        (supply.turn === item.turn &&
          (item.kind === "cityIncome" ||
            (item.kind === "strikeResult" && item.loss?.origin === "burning"))))
    )
      return supply.cashBefore;
    if (item.kind === "levy") {
      const before = item.balances.get(seat);
      if (before !== undefined) return before;
      continue;
    }
    if (item.kind === "treasureTraded" || item.kind === "sellerChange") {
      if (item.sellerSeat === seat)
        return item.kind === "sellerChange" ? item.cashBefore : item.sellerCashAfter - item.price;
      continue;
    }
    if (item.kind === "cityIncome") {
      // 玩家查阅过本轮的一部分。其余回执等到末笔再揭晓，已公开的余额保留。
      if (income?.round === item.round) {
        const shown = income.rewards.find((entry) => entry.seat === seat);
        if (shown) return shown.cashAfter;
      }
      const reward = item.rewards.find((entry) => entry.seat === seat);
      if (reward) return reward.cashBefore;
      continue;
    }
    let before: number | null = null;
    for (const { strike, loss } of pendingCities(item)) {
      if (loss.owner === seat && loss.capitalLoss !== null) {
        const { amount, cashAfter } = loss.capitalLoss;
        const current = frame && strikeFrames(frame).find((city) => city.strike === strike);
        if (current?.stage === "retained" || current?.stage === "paid") return cashAfter;
        if (before === null) before = cashAfter + amount;
      }
      const reward = loss.rewards.find((item) => item.seat === seat);
      if (before === null && reward) before = reward.cashBefore;
    }
    if (before !== null) return before;
  }
  return supply ? supply.cashBefore : null;
}

export function finalStrikeFrame({
  strike,
  loss,
  group,
}: Pick<StrikeResult, "strike" | "loss" | "group">): StrikeFrame {
  if (group) return { strike, loss, group, stage: "paid" };
  if (loss === null) return { strike, loss, stage: "voided" };
  // 火攻命中已经打空的都城，公布零实扣后停在目标城。
  if (loss.origin === "fireBlast" && loss.shieldLoss === 0 && loss.defenseLoss === 0)
    return { strike, loss, stage: "target" };
  if (loss.origin === "upgrade" || loss.origin === "restore" || loss.origin === "fortify")
    return { strike, loss, stage: loss.origin };
  if (loss.rewards.length > 0) return { strike, loss, stage: "paid" };
  if (loss.impact === "capitalBreached") return { strike, loss, stage: "retained" };
  if (loss.takeover !== null) return { strike, loss, stage: "taken" };
  if (loss.impact === "demolished") return { strike, loss, stage: "rebuilt" };
  return { strike, loss, stage: loss.defenseLoss > 0 ? "defense" : "shield" };
}
