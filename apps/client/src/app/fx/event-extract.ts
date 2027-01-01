// 单机和联机共用的表现事件提取器。按引擎 GameEvent 批次生成有序的 PresentationEvent。
// 提取时定格当时的城格和槽位偏移，播放时只用显示城心投影（ADR-0029）。
// 行军、归账、珍宝共用这次顺序分发。每条权威事件的演出起点在分发前记下。
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import type { GameEvent, GameEventBody } from "@dafung/core/engine/game-events";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import type { CityDamageImpact, CityDamageOrigin } from "@dafung/core/engine/city-damage";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { eventSeat, eventSeatPlayer, type FxPresentedKind } from "@dafung/core/engine/event-tiers";
import type {
  SeatReaction,
  SeatPresentationState,
  SeatSnapshot,
} from "@dafung/core/protocol/seat-record";
import type { SharpenedSpear } from "./sharpen-spear";
import { createCashExtractor, type CashCursors, type BatchState } from "./cash-extract";
import { nextReceiptIndex } from "./settlement-receipt";
import { collectSkillIncomes, type SkillIncomes } from "./skill-income";
import { treasureExplorationOf, treasureTransfers, type TreasureTrades } from "./treasure-receipts";
import {
  addReward,
  cardAimOf,
  type CardAim,
  type PendingPayment,
  type StrikeResult,
  cityHit,
  cityImprovement,
  cityStatusChange,
  cityStatusBefore,
  localStrike,
  strikeOf,
  strikeLoss,
  type CityStrike,
  type StrikeLoss,
} from "./city-strike";
import {
  createPublicCardReader,
  pawnEffect,
  pawnSound,
  type JinnangPublicCards,
} from "./public-cards";
import { createMarchExtractor, type MarchCursors } from "./march-extract";
import { openMarchBatch } from "./useMarch";
import { duelSide, settledDuelSides } from "./presentation";
import type {
  CityDamageSound,
  DuelSide,
  FxSink,
  JinnangSettlement,
  MarchInspection,
  PresentationEvent,
  PropertyChangedEvent,
  SealEvent,
  SealSound,
} from "./presentation";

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

/** 同一局的行军、亮牌与归账游标跨批保留。 */
interface ExtractCursors extends MarchCursors, CashCursors {
  /** 本批各条权威事件对应的首个表现事件位置，供公开播报按原顺序交接。 */
  cueStarts: number[];
  trades: TreasureTrades;
  skillIncomes: SkillIncomes;
  /** 合批时最后一个实际回合从哪条表现事件开始。 */
  lastTurnStart: number;
  spear: SharpenedSpear | null;
  strike: CityStrike | null;
  jinnang: (JinnangSettlement & { aim: CardAim; reading?: AbortController }) | null;
}

export function createExtractCursors(): ExtractCursors {
  return {
    cueStarts: [],
    trades: new Map(),
    skillIncomes: new Map(),
    lastTurnStart: 0,
    spear: null,
    strike: null,
    jinnang: null,
    marchRoll: null,
    marchBonuses: null,
    marchInspection: null,
    cityIncome: null,
    cityRewards: new Map(),
  };
}

function cityDamageSound(
  impact: CityDamageImpact,
  origin: CityDamageOrigin,
  strike: CityStrike,
): CityDamageSound {
  switch (impact) {
    case "hit":
      if (origin === "fireBlast") return "fireBlast";
      // 「锦囊妙计」沿用公开用法。破防与攻陷各自独占重音。
      return strike.cardId === "冲车" ? "ramHit" : "cityHit";
    case "capitalBreached":
    case "demolished":
      return "cityBreach";
    case "conquest":
      return "cityConquest";
  }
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
    tileIndex: tileIndexOfProperty(state.board, propertyId),
    level,
    ownerColorIndex: ownerSeat === null ? null : state.players[ownerSeat].colorIndex,
    levelChanged: false,
    ownerChanged: true,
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

function departingCities(
  { board, previousPlayers }: BatchState,
  seat: number,
  preceding: readonly GameEvent[],
) {
  let index: number | null = null;
  if (previousPlayers != null) {
    const { capitalIndex, properties } = previousPlayers[seat];
    if (capitalIndex >= 0) {
      const { propertyId } = board.at(capitalIndex);
      if (!properties.some((row) => row.propertyId === propertyId))
        throw new Error(`出局席 ${seat} 缺少原都城 ${propertyId} 的持有记录`);
      index = capitalIndex;
    }
  }
  // 合批时也可能在本批前段才建都。同席较早的攻陷和变卖不属于这次交回。
  const releasedCities: number[] = [];
  for (const event of preceding) {
    if (event.seat !== seat) continue;
    if (event.kind === "capitalSelected") index = event.tileIndex;
    if (
      event.kind === "assetTransferred" &&
      event.conquest === undefined &&
      event.toSeat === null
    ) {
      const tile = tileIndexOfProperty(board, event.propertyId);
      if (tile !== index) releasedCities.push(tile);
    }
  }
  return { capitalIndex: index, ...(releasedCities.length > 0 && { releasedCities }) };
}

// ─────────────────────── 主提取 ───────────────────────
/**
 * 事件批 → 表现事件(单机/联机共用;数组顺序=播放顺序)。
 * @param state        转移后的座位局面及静态棋盘，供解析坐标和座位归属
 * @param events       本次状态转移或合并后的事件批，词汇表见 packages/core/src/engine/game-events.ts
 * @param prePositions 批首各座位棋子位置，供行军截短与批内锦囊定位。未知位置的棋子按水合状态定位。
 * @param selfSeat     当前客户端座位；无本座时只提取公开表现
 */
export function extractBatchEvents(
  state: BatchState & {
    previousTurn?: Pick<SeatSnapshot, "turnNumber" | "activeIndex" | "cityDamageBonus"> | null;
  },
  events: readonly GameEvent[],
  prePositions?: ReadonlyArray<number | null>,
  selfSeat: number | null = null,
  cursors = createExtractCursors(),
  previousInspection: MarchInspection | null = null,
  previousReaction: Pick<SeatReaction, "seq" | "view"> | null = null,
  pendingPayments: readonly PendingPayment[] = [],
  previousTies: MatchStatistics["duels"] = [],
): PresentationEvent[] {
  const events_: PresentationEvent[] = [];
  cursors.cueStarts = [];
  cursors.lastTurnStart = 0;
  // 归座后可从出牌、应答或收尾续接。批末可能已经进入同席的额外回合。
  if (state.previousTurn) {
    const { turnNumber, activeIndex, cityDamageBonus } = state.previousTurn;
    cursors.spear =
      cityDamageBonus > 0 ? { turn: turnNumber, seat: activeIndex, bonus: cityDamageBonus } : null;
  }
  const transfers = treasureTransfers(events);
  cursors.trades = transfers.trades;
  cursors.skillIncomes = collectSkillIncomes(state, events, transfers);
  const march = createMarchExtractor(
    state,
    events,
    cursors,
    events_,
    prePositions,
    previousInspection,
  );
  const { tokens, tokenAnchor } = march;
  const cash = createCashExtractor(state, events, cursors, march, pendingPayments);
  const board = state.board;
  const beforeCity = (index: number, propertyId: string) =>
    cityStatusBefore(
      state.previousPlayers,
      events,
      index,
      eventSeat(state.players, events[index]),
      propertyId,
    );
  const readPublicCard = createPublicCardReader(state.gameId, events, previousReaction, tokens);
  let duelShown =
    previousReaction?.view.kind === "pindian" && previousReaction.view.preview.kind !== "treasure";
  let gainSeal: SealEvent | undefined;
  let theftCard: JinnangPublicCards | null = null;
  let dismantleCard: JinnangPublicCards | null = null;
  let fireSource: CityStrike["fireSource"];
  let burningTurn: number | undefined;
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
    const cardCue = readPublicCard(i);
    if (cardCue !== undefined && ev.kind !== "duelResolved") {
      const { table, enter } = cardCue;
      if (enter === "root") cursors.strike = null;
      if (table.kind === "jinnang") {
        if (table.stage === "played" || table.stage === "restored") {
          const effect = jinnangCardOf(table.root.cardId).effect.kind;
          if (effect === "stealTreasure") theftCard = table;
          if (effect === "dismantle") dismantleCard = table;
        }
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
      if (table.kind === "skill") {
        cardCue.aim = cardAimOf(board, tokens, table);
        events_.push({ kind: "landPulse", at: cardCue.aim.from });
      }
      if (
        cursors.strike === null &&
        ((table.kind === "skill" && table.targets.kind === "city") ||
          (table.kind === "jinnang" &&
            ["cityDamage", "cityDefenseRecovery", "fortify", "fireWall", "purify"].includes(
              jinnangCardOf(table.root.cardId).effect.kind,
            )))
      ) {
        if (!cardCue.aim) throw new Error("攻城缺少原牌指向");
        cursors.strike = strikeOf(state, cardCue, cardCue.aim);
      }
      if (ev.kind !== "jinnangVoided") events_.push(cardCue);
      // 自用牌跟单张终判走，累计加成在回合结束时清零也不出声。
      const effect = pawnEffect(cardCue)?.kind;
      if (effect === "cityDamageBonus" || effect === "marchBonus" || effect === "extraTurn")
        events_.push(pawnSound(effect));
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
        cardId: cardCue.table.root.cardId,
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
      case "diceRolled":
        march.rollDice(ev);
        break;
      case "marchArrived":
      case "capitalHalt":
        march.arrive(ev);
        break;
      case "capitalSelected": {
        // 以公开建都事件为准，所有席位在实际都城落印升旗。
        const seat = eventSeat(state.players, ev);
        tokens[seat].position = ev.tileIndex;
        events_.push({
          kind: "capitalFounded",
          seat,
          candidates: ev.offeredCapitals,
          cost: ev.cost,
          balance: cash.balanceBefore(i, seat) - ev.cost,
          seal: sealEvent(ev.tileIndex, "筑", undefined, "stamp"),
          city: propertyChangedEvent(state, ev.propertyId, seat, ev.holding.level),
        });
        break;
      }
      case "propertyBought": {
        // 购地把印章和铜钱入囊合在钤定拍，价款由右栏回执显示。
        const seat = eventSeat(state.players, ev);
        const cashBefore = cash.balanceBefore(i, seat);
        const city = propertyChangedEvent(state, ev.propertyId, seat, ev.holding.level);
        events_.push(
          {
            ...sealEvent(city.tileIndex, "据", undefined, "buy"),
            purchase: { turn: ev.turn, propertyId: ev.propertyId, cashBefore, price: ev.price },
          },
          city,
        );
        break;
      }
      case "propertyUpgraded": {
        const result = cityImprovement(state, ev, i, null, beforeCity(i, ev.propertyId));
        events_.push({
          strike: result.strike,
          kind: "propertyChanged",
          tileIndex: result.strike.tileIndex,
          level: ev.holding.level,
          ownerColorIndex: state.players[eventSeat(state.players, ev)].colorIndex,
          levelChanged: true,
          ownerChanged: false,
          sound: "upgrade",
        });
        events_.push(result);
        break;
      }
      case "cityDamageBonusChanged":
        cursors.spear =
          ev.bonus === 0
            ? null
            : { seat: eventSeat(state.players, ev), turn: ev.turn, bonus: ev.bonus };
        break;
      case "propertyDamaged": {
        // 实时批多一条燃烧计时，历史直接相邻的两条公开事实是保城与城损。
        const prior = events[i - 1];
        const hit = cityHit(
          state,
          ev,
          prior?.kind === "propertyBurningTicked" ? events[i - 2] : prior,
        );
        const owner = eventSeat(state.players, ev);
        const fromCard = ev.origin === "jinnang" || ev.origin === "fireBlast";
        if (fromCard) cursors.strike = null;
        const action = fromCard
          ? strike
          : localStrike(state, ev.sourceSeat === null ? owner : ev.sourceSeat, ev);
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
            : cityDamageSound(ev.impact, ev.origin, action);
        // 攻陷的播报条目由易主回执创建，其余城损即时报出。
        const eventIndex = ev.impact === "conquest" ? nextReceiptIndex(events, i) : i;
        const loss = strikeLoss(state, action, hit, events, eventIndex, sound, cursors.spear);
        if (fromCard && ev.shieldLoss > 0 && ev.defenseLoss === 0) loss.sound = "shieldHit";
        const before = beforeCity(i, ev.propertyId);
        loss.beforeHolding = before.beforeHolding;
        cash.recordHit(hit, loss);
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
      case "propertyDefenseRestored": {
        events_.push(cityImprovement(state, ev, i, strike, beforeCity(i, ev.propertyId)));
        cursors.strike = null;
        break;
      }
      case "propertyBurningChanged":
      case "propertyShieldChanged": {
        if (ev.kind === "propertyBurningChanged" && ev.burning !== null) break;
        if (ev.kind === "propertyBurningChanged" || ev.reason !== "ownershipChanged") {
          const before = beforeCity(i, ev.propertyId);
          const result = cityStatusChange(state, ev, i, strike, before);
          if (result.loss.origin === "expired")
            appendCity(`expired/${ev.round}/${ev.seat}`, result);
          else {
            events_.push(result);
            cursors.strike = null;
          }
        }
        break;
      }
      case "fireWallImpact": {
        // 一张牌只奏一次重音，绑定实际命中它的城。整组读数独立于声音。
        const first = groups.get(`fireWall/${ev.castSeq}`);
        const tile = tileIndexOfProperty(board, ev.propertyId);
        const city = first?.group
          ? first.group.cities.find((hit) => hit.strike.tileIndex === tile)
          : first;
        if (!city || city.strike.tileIndex !== tile || city.loss.impact !== ev.impact)
          throw new Error("火烧连营重音与实际命中不符");
        city.loss.sound = cityDamageSound(ev.impact, "fireWall", city.strike);
        break;
      }
      case "cashChanged": {
        const receipt = cash.changed(ev, i);
        if (receipt) events_.push(receipt);
        break;
      }
      case "treasureExplored": {
        const exploration = treasureExplorationOf(state, ev);
        if (ev.outcome.kind === "gained") exploration.gainSeal = gainSeal;
        events_.push(exploration);
        gainSeal = undefined;
        break;
      }
      case "contestPrizeGranted":
        break;
      case "treasureGained": {
        const seat = eventSeat(state.players, ev);
        // 同次领奖在获奖席的棋位只盖一次得印，各件触发的技能和银两仍逐笔处理。
        const prizeNumber = transfers.prizeNumbers.get(ev);
        if (prizeNumber !== undefined && prizeNumber > 1) break;
        const transfer = transfers.transferredGains.get(ev);
        if (transfer?.kind === "treasureTraded") break;
        if (transfer) {
          if (!theftCard || theftCard.root.seat !== seat)
            throw new Error("夺宝回执缺少生效的窃玉偷香");
          theftCard.theft = { victimSeat: transfer.victimSeat, treasure: ev.treasure };
          theftCard = null;
        }
        const seal = sealEvent(tokens[seat].position, "得", "gold", transfer ? null : "stamp");
        if (!transfer) gainSeal = seal;
        events_.push(seal);
        break;
      }
      case "treasureTraded": {
        const treasure = transfers.trades.get(ev)!;
        events_.push(cash.trade(ev, treasure));
        break;
      }
      case "assetLiquidated": {
        // 逐件显示变卖所得及城池易主，集中在整批清偿时发声。
        const seat = eventSeat(state.players, ev);
        events_.push(cash.liquidation(seat, ev.amount));
        if (ev.asset.kind === "property")
          events_.push(propertyChangedEvent(state, ev.asset.id, null, null));
        break;
      }
      case "bankruptcySettled": {
        const seat = eventSeat(state.players, ev);
        if (!transfers.isDeliveryTurn(ev, seat))
          events_.push({ kind: "sound", event: "ledgerClose" });
        break;
      }
      case "propertyBurningTicked": {
        // 首城一次排入本回合的火焰，后续战果与收支的播报起点不再挪动。
        if (burningTurn === ev.turn) break;
        burningTurn = ev.turn;
        for (let j = i; j < events.length && events[j].turn === ev.turn; j++) {
          const tick = events[j];
          if (tick.kind !== "propertyBurningTicked" || tick.actualDamage === 0) continue;
          events_.push({
            kind: "cityBurned",
            tileIndex: tileIndexOfProperty(board, tick.propertyId),
            actualDamage: tick.actualDamage,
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
          ...departingCities(state, seat, events.slice(0, i)),
          ...(ev.creditorSeat === null && {
            bank: { sweptCash: ev.sweptCash, treasureCount: ev.treasureCount },
          }),
          pawn: tokenAnchor(seat),
        });
        tokens[seat].isBankrupt = true;
        break;
      }
      case "jinnangAnnounced": {
        // 指示线标出目标，右栏回执列出出牌者和锦囊。
        const seat = eventSeat(state.players, ev);
        march.announce(ev);
        // 识破的指示线由实际结算事件发出。原牌与指示线只定格一次端点。
        if (cardCue?.aim && cardCue.aim.lines.length > 0)
          events_.push({
            kind: "jinnangPlayed",
            playerId: tokens[seat].id,
            cardId: ev.cardId,
            lines: cardCue.aim.lines,
          });
        break;
      }
      case "skillFired": {
        if (ev !== cash.paidSkill) {
          const seat = eventSeat(state.players, ev);
          if (ev.borrowed !== undefined)
            events_.push({ kind: "handDraw", seat, count: 1, self: seat === selfSeat });
          if (!march.collectSkillBonus(ev, seat))
            events_.push({ kind: "passiveSkill", seat, skillId: ev.skillId });
        }
        break;
      }
      case "jinnangVoided": {
        const seat = eventSeat(state.players, ev);
        const { cardId, result } = ev;
        const { userSeat } = result;
        eventSeatPlayer(state.players, userSeat, "jinnangVoided");
        events_.push({
          kind: "jinnangPlayed",
          playerId: tokens[seat].id,
          cardId,
          lines: [{ from: tokenAnchor(seat), to: tokenAnchor(userSeat) }],
          counter: true,
        });
        if (cardCue !== undefined) events_.push(cardCue);
        if (result.kind !== "counter") events_.push({ kind: "sound", event: "jinnangCountered" });
        if (strike !== null && result.kind === "whole") {
          cursors.strike = null;
          events_.push({ kind: "strikeResult", turn: ev.turn, strike, eventIndex: i, loss: null });
        }
        break;
      }
      case "jinnangRestored":
        // 火烧连营由原牌恢复的公开判词带出回音，给实线走完后的火头留空。
        if (strike?.cardId !== "火烧连营")
          events_.push({ kind: "sound", event: "jinnangRestored" });
        break;
      case "peekApplied": {
        // 旁观席沿用公开亮牌和指向。裁空的牌列不能在换席时被当成真正的空手窥探。
        const viewerSeat = eventSeat(state.players, ev);
        if (ev.viewerSeat !== viewerSeat) throw new Error("窥探授权与出牌席不符");
        if (selfSeat !== viewerSeat) break;
        const { guohao, colorIndex } = eventSeatPlayer(
          state.players,
          ev.targetSeat,
          "peekApplied.targetSeat",
        );
        events_.push({
          kind: "peekRevealed",
          viewerSeat,
          cardId: ev.cardId,
          guohao,
          colorIndex,
          hand: [...ev.hand],
        });
        break;
      }
      case "reactionOpened": {
        if (ev.view.kind === "march") march.inspect(ev.turn, ev.view);
        events_.push({ kind: "reactionOpened", seq: ev.seq });
        break;
      }
      case "duelResolved": {
        // 点数、胜者来自权威事件；呈现时签面按座位号依序落定。
        if (ev.sides.length < 2) throw new Error("事件消费:duelResolved 至少需要两席");
        if (ev.winnerSeat !== null && !ev.sides.some(({ seat }) => seat === ev.winnerSeat))
          throw new Error(`事件消费:duelResolved.winnerSeat=${ev.winnerSeat} 不在拼点座位中`);
        const sides: DuelSide[] = [...ev.sides]
          .sort((a, b) => a.seat - b.seat)
          .map((roll) => duelSide(roll, state.players));
        // 只复用上一窗已经亮出的原骰与退签，不拿本批尚待揭晓的结果补签。
        const shown = duelShown ? settledDuelSides(ev.sides, previousTies, state.players) : null;
        events_.push({
          kind: "duelSigns",
          contest: ev.contest,
          turn: ev.turn,
          sides,
          winnerSeat: ev.winnerSeat,
          rolls: ev.sides,
          selfSeat,
          shown,
        });
        duelShown = false;
        if (cardCue !== undefined) events_.push(cardCue);
        break;
      }
      case "jinnangDrawn": {
        const seat = eventSeat(state.players, ev);
        events_.push({ kind: "handDraw", seat, count: ev.count, self: seat === selfSeat });
        break;
      }
      case "skillGained":
        if (ev.replacedSkillId !== null)
          events_.push({
            kind: "skillReplaced",
            seat: eventSeat(state.players, ev),
            skillId: ev.skillId,
            replacedSkillId: ev.replacedSkillId,
          });
        break;
      case "jinnangInflicted":
        events_.push({ kind: "drawStatus", seat: ev.targetSeat, skipNextDraw: true });
        events_.push(pawnSound("skipDraw"));
        break;
      case "turnDrawSkipped":
        events_.push({
          kind: "drawStatus",
          seat: eventSeat(state.players, ev),
          skipNextDraw: false,
        });
        break;
      case "dismantleResolved":
        if (
          !dismantleCard ||
          dismantleCard.root.seat !== ev.seat ||
          dismantleCard.targets.kind !== "seat" ||
          dismantleCard.targets.ids[0] !== ev.targetSeat
        )
          throw new Error("弃牌回执与生效的过河拆桥不符");
        dismantleCard.dismantle = {
          targetSeat: ev.targetSeat,
          discardedCardId: ev.discardedCardId,
        };
        dismantleCard = null;
        break;
      // 公开牌已处理应答扣牌和主动技亮牌，夺宝在同批 treasureGained 中静音盖印。
      case "reactionAnswered":
      case "skillActivated":
        break;
      case "treasureStolen":
        events_.push(pawnSound("stealTreasure"));
        break;
      case "turnStarted": {
        const seat = eventSeat(state.players, ev);
        cursors.lastTurnStart = firstCue;
        march.startTurn();
        if (seat === selfSeat)
          events_.push({
            kind: "turnOpening",
            gameId: state.gameId,
            seat,
            round: ev.round,
            turn: ev.turn,
          });
        break;
      }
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
  }
  for (const first of groups.values()) {
    const { group } = first;
    // 只退盾不产生 fireWallImpact。整张牌都没扣防，才把格挡交给第一座实扣的城。
    if (first.loss.origin === "fireWall") {
      const cities = group ? group.cities : [first];
      const blocked = cities.find(({ loss }) => loss.shieldLoss > 0);
      if (blocked && cities.every(({ loss }) => loss.defenseLoss === 0))
        blocked.loss.sound = "shieldHit";
    }
    if (group)
      for (const { loss } of group.cities)
        for (const reward of loss.rewards) addReward(group.rewards, reward);
  }
  return events_;
}
