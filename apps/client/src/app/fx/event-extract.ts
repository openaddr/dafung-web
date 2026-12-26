// 单机和联机共用的表现事件提取器。按引擎 GameEvent 批次生成有序的 PresentationEvent。
// 提取时定格当时的城格和槽位偏移，播放时只用显示城心投影（ADR-0029）。
// 行军、归账、珍宝共用这次顺序分发。每条权威事件的演出起点在分发前记下。
import type { GameEvent, GameEventBody } from "@dafung/core/engine/game-events";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import type { CityDamageImpact } from "@dafung/core/engine/city-damage";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { eventSeat, eventSeatPlayer, type FxPresentedKind } from "@dafung/core/engine/event-tiers";
import type { SeatReaction, SeatPresentationState } from "@dafung/core/protocol/seat-record";
import { formatBroadcastNotice } from "./broadcast-notice";
import {
  createCashExtractor,
  createCashCursors,
  type CashCursors,
  type BatchState,
} from "./cash-extract";
import { treasureExplorationOf, treasureTransfers, type TreasureTrades } from "./treasure-receipts";
import {
  collectCitySettlement,
  createCitySettlementCursor,
  recordMatchNotice,
  recordTreasureTrade,
} from "./city-settlement";
import {
  addReward,
  cardAimOf,
  type CardAim,
  type PendingPayment,
  type StrikeResult,
  cityImprovement,
  cityStatusChange,
  cityStatusBefore,
  localStrike,
  strikeOf,
  strikeLoss,
  type CityStrike,
  type StrikeLoss,
} from "./city-strike";
import { createPublicCardReader } from "./public-cards";
import { createMarchExtractor, createMarchCursors, type MarchCursors } from "./march-extract";
import { duelSide, settledDuelSides } from "./presentation";
import type { SoundEvent } from "./sound-clips";
import type {
  CityDamageSound,
  DuelSide,
  JinnangSettlement,
  MarchInspection,
  PresentationEvent,
  PropertyChangedEvent,
  SealEvent,
  SealSound,
} from "./presentation";

export { anchorMarches } from "./march-extract";

/** 同一局的行军、亮牌与归账游标跨批保留。 */
interface ExtractCursors extends MarchCursors, CashCursors {
  /** 本批各条权威事件对应的首个表现事件位置，供公开播报按原顺序交接。 */
  cueStarts: number[];
  trades: TreasureTrades;
  /** 合批时最后一个实际回合从哪条表现事件开始。 */
  lastTurnStart: number;
  strike: CityStrike | null;
  jinnang: (JinnangSettlement & { aim: CardAim; reading?: AbortController }) | null;
  citySettlement: ReturnType<typeof createCitySettlementCursor>;
}

export function createExtractCursors(): ExtractCursors {
  return {
    cueStarts: [],
    trades: new Map(),
    lastTurnStart: 0,
    strike: null,
    jinnang: null,
    ...createMarchCursors(),
    ...createCashCursors(),
    citySettlement: createCitySettlementCursor(),
  };
}

const CITY_DAMAGE_SOUND: Record<CityDamageImpact, CityDamageSound> = {
  hit: "cityHit",
  capitalBreached: "cityBreach",
  demolished: "cityBreach",
  conquest: "cityConquest",
};

/** 按地产 ID 查找棋盘格，地图缺少该地产时直接报错。 */
function tileOfProperty(state: SeatPresentationState, propertyId: string): number {
  return tileIndexOfProperty(state.board, propertyId);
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

function departingCapitalIndex(
  { board, previousPlayers }: BatchState,
  seat: number,
  preceding: readonly GameEvent[],
): number | null {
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
  // 合批时也可能在本批前段才建都，倒旗只取出局前的城格。
  for (const event of preceding) {
    if (event.seat === seat && event.kind === "capitalSelected") index = event.tileIndex;
  }
  return index;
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
  state: BatchState,
  events: readonly GameEvent[],
  prePositions?: ReadonlyArray<number | null>,
  selfSeat: number | null = null,
  cursors = createExtractCursors(),
  previousInspection: MarchInspection | null = null,
  previousReaction: Pick<SeatReaction, "seq" | "view"> | null = null,
  pendingPayments: readonly PendingPayment[] = [],
): PresentationEvent[] {
  const events_: PresentationEvent[] = [];
  cursors.cueStarts = [];
  cursors.lastTurnStart = 0;
  const transfers = treasureTransfers(events);
  cursors.trades = transfers.trades;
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
  const readPublicCard = createPublicCardReader(state.gameId, events, previousReaction, tokens);
  let duelShown =
    previousReaction?.view.kind === "pindian" && previousReaction.view.preview.kind === "victory";
  let hasSettlementInBatch = false;
  let gainSeal: SealEvent | undefined;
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
      case "diceRolled":
        march.rollDice(ev);
        break;
      case "marchArrived":
      case "capitalHalt":
        march.arrive(ev, i, note);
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
        cash.recordHit(ev.propertyId, loss);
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
        const receipt = cash.changed(ev, i, note);
        if (receipt) events_.push(receipt);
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
        const treasure = transfers.trades.get(ev)!;
        const payment = cash.trade(ev, i, treasure);
        recordTreasureTrade(cursors.citySettlement, ev, treasure);
        events_.push(payment);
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
            tileIndex: tileOfProperty(state, tick.propertyId),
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
          capitalIndex: departingCapitalIndex(state, seat, events.slice(0, i)),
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
        note();
        break;
      }
      case "skillFired": {
        if (ev !== cash.paidSkill) {
          const seat = eventSeat(state.players, ev);
          if (!march.collectSkillBonus(ev, seat))
            events_.push({ kind: "passiveSkill", seat, skillId: ev.skillId });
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
          guohao: state.players[ev.targetSeat].guohao,
          hand: [...ev.hand],
        });
        break;
      }
      case "reactionOpened": {
        if (ev.view.kind === "march") march.inspect(ev.turn, ev.view);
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
      case "jinnangDrawn":
        march.draw(ev, selfSeat, note);
        break;
      case "jinnangExhausted":
      case "turnDrawSkipped":
        note();
        break;
      case "turnStarted":
        cursors.lastTurnStart = firstCue;
        march.startTurn();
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
  march.finish();
  for (const { group } of groups.values()) {
    if (group)
      for (const { loss } of group.cities)
        for (const reward of loss.rewards) addReward(group.rewards, reward);
  }
  return events_;
}
