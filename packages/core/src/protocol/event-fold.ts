import {
  EVENT_TIERS,
  eventSeat,
  eventSeatPlayer,
  type FoldHandledKind,
} from "../engine/event-tiers";
import {
  nextContestPrize,
  nextExploration,
  type GameEvent,
  type GameEventBody,
} from "../engine/game-events";
import { borrowedCardOf, collectSiegeCard } from "../engine/borrow-arrows";
import { netWorth } from "../engine/networth";
import { recordContestCards } from "../engine/contest-scoring";
import { spendStratagem } from "../engine/trend-stratagem";
import { applySkillFire, applySkillGain, heldSkillOf } from "../engine/held-skills";
import { applyExchangeDiscard } from "../engine/jinnang-exchange";
import type { HoldingRecord } from "../engine/player-record";
import type { SeatPlayer, SeatSnapshot } from "./seat-record";

function holdingOf(player: SeatPlayer, propertyId: string): HoldingRecord {
  const holding = player.properties.find((city) => city.propertyId === propertyId);
  if (holding === undefined) throw new Error(`事件消费:${propertyId} 不在 ${player.guohao} 名下`);
  return holding;
}

function removeHolding(player: SeatPlayer, propertyId: string): void {
  const index = player.properties.findIndex((city) => city.propertyId === propertyId);
  if (index < 0) throw new Error(`事件消费:${propertyId} 不在 ${player.guohao} 名下`);
  player.properties.splice(index, 1);
}

function removeTreasure(player: SeatPlayer, treasureId: string): void {
  const index = player.treasures.findIndex((treasure) => treasure.id === treasureId);
  if (index < 0) throw new Error(`事件消费:${treasureId} 不在 ${player.guohao} 名下`);
  player.treasures.splice(index, 1);
}

function consumeCard(
  snapshot: SeatSnapshot,
  player: SeatPlayer,
  cardId: string,
  handIndex?: number,
): void {
  if (handIndex !== undefined || player.jinnangHand.length > 0) {
    if (handIndex === undefined || player.jinnangHand[handIndex] !== cardId)
      throw new Error(`事件消费:手牌位置 ${handIndex} 无锦囊【${cardId}】`);
    player.jinnangHand.splice(handIndex, 1);
  }
  if (player.jinnangHandCount <= 0) throw new Error("事件消费:空手牌不能扣除锦囊");
  player.jinnangHandCount--;
  snapshot.jinnangDiscard.push(cardId);
}

/** 按权威结算顺序推进可见事实。拍终的相位和操作权随帧交付。 */
export function foldEventBatch(snapshot: SeatSnapshot, events: readonly GameEvent[]): SeatSnapshot {
  if (events.length === 0) return snapshot;
  const next: SeatSnapshot = {
    ...snapshot,
    takenCapitalIndices: [...snapshot.takenCapitalIndices],
    jinnangDiscard: [...snapshot.jinnangDiscard],
    pendingReaction: structuredClone(snapshot.pendingReaction),
    events: [],
  };
  // 同一批只在每席首次写入时复制，嵌套的城池、持技和手牌也与旧副本隔离。
  const editPlayer = (seat: number, label: string) => {
    const player = eventSeatPlayer(next.players, seat, label);
    if (player !== snapshot.players[seat]) return player;
    if (next.players === snapshot.players) next.players = [...snapshot.players];
    next.players[seat] = structuredClone(player);
    return next.players[seat];
  };
  const editActor = (event: GameEvent) => editPlayer(eventSeat(next.players, event), event.kind);
  for (const event of events) {
    if (!Object.hasOwn(EVENT_TIERS, event.kind)) continue;
    next.round = event.round;
    next.turnNumber = event.turn;
    next.lastExploration = nextExploration(next.lastExploration, event);
    next.contestPrize = nextContestPrize(next.contestPrize, event);
    if (next.trendContest?.name === "奇谋百出")
      next.trendContest = recordContestCards(next.trendContest, event);
    next.events.push(event.kind === "peekApplied" ? { ...event, hand: [] } : event);
    switch (event.kind) {
      case "gameStarted":
        next.activeIndex = eventSeat(next.players, event);
        next.roundAnchor = next.activeIndex;
        next.jinnangDeckCount = event.jinnangDeckCount;
        if (event.openingAssets.length !== next.players.length)
          throw new Error("事件消费:开局资产数量与座位数不符");
        for (const [seat, starting] of event.openingAssets.entries()) {
          const player = editPlayer(seat, event.kind);
          player.jinnangHandCount = starting.jinnangHandCount;
          player.jinnangHand = starting.jinnangHand === undefined ? [] : [...starting.jinnangHand];
          player.treasures = [...starting.treasures];
        }
        break;
      case "turnStarted":
        next.activeIndex = eventSeat(next.players, event);
        next.pendingJinnang = null;
        next.pendingSkill = null;
        next.pendingReaction = null;
        break;
      case "turnEnded":
        next.pendingJinnang = null;
        next.pendingSkill = null;
        break;
      case "roundStarted":
        next.activeIndex = event.activeIndex;
        next.roundAnchor = eventSeat(next.players, event);
        break;
      case "trendChanged":
        next.trend = event.trend;
        break;
      case "trendContestChanged":
        next.trendContest =
          event.contest?.name === "奇谋百出" &&
          next.trendContest?.name === "奇谋百出" &&
          event.contest.startRound === next.trendContest.startRound
            ? { ...event.contest, scoredCards: next.trendContest.scoredCards }
            : event.contest;
        break;
      case "contestPrizeGranted":
        // 回执由 nextContestPrize 更新，银两、锦囊和珍宝各随对应事件入账。
        eventSeat(next.players, event);
        break;
      case "roundSkillDraftOpened":
      case "roundEnded":
        next.roundAnchor = eventSeat(next.players, event);
        break;
      case "gameOver":
        next.isOver = true;
        next.winReason = event.reason;
        next.winner =
          event.reason === "aborted" ? null : next.players[eventSeat(next.players, event)].id;
        next.statistics = event.statistics;
        next.pendingReaction = null;
        break;
      case "diceRolled":
        next.lastRoll = { die: event.die };
        break;
      case "marchArrived":
      case "capitalHalt":
        if (event.kind === "marchArrived" && event.interceptedBy !== undefined) {
          const { seat, cardId, handIndex } = event.interceptedBy;
          consumeCard(next, editPlayer(seat, event.kind), cardId, handIndex);
        }
        editActor(event).position = event.tileIndex;
        next.lastMove = event.path;
        break;
      case "landingResolved":
        eventSeat(next.players, event);
        break;
      case "capitalSelected": {
        const player = editActor(event);
        player.cash -= event.cost;
        player.capitalIndex = event.tileIndex;
        player.position = event.tileIndex;
        player.properties.push(structuredClone(event.holding));
        next.takenCapitalIndices.push(event.tileIndex);
        break;
      }
      case "propertyBought": {
        const player = editActor(event);
        player.cash -= event.price;
        player.properties.push(structuredClone(event.holding));
        break;
      }
      case "propertyUpgraded":
        Object.assign(
          holdingOf(editActor(event), event.propertyId),
          structuredClone(event.holding),
        );
        break;
      case "propertyDamaged":
      case "propertyShieldChanged": {
        const holding = holdingOf(editActor(event), event.propertyId);
        if (event.kind === "propertyDamaged") {
          holding.level = event.level;
          holding.defense = event.defense;
          holding.burning = event.burning;
          holding.damageRanking = event.damageRanking;
        }
        if (event.shield === null) delete holding.shield;
        else holding.shield = event.shield;
        break;
      }
      case "propertyDefenseRestored": {
        const holding = holdingOf(editActor(event), event.propertyId);
        holding.defense = event.defense;
        if (event.damageRanking !== undefined) holding.damageRanking = event.damageRanking;
        break;
      }
      case "propertyBurningChanged":
        holdingOf(editActor(event), event.propertyId).burning = event.burning;
        break;
      case "cityDamageBonusChanged":
        eventSeat(next.players, event);
        next.cityDamageBonus = event.bonus;
        break;
      case "assetTransferred": {
        removeHolding(editActor(event), event.propertyId);
        if (event.toSeat !== null) {
          if (event.holding === null) throw new Error("事件消费:城池易主缺少新持有记录");
          editPlayer(event.toSeat, event.kind).properties.push(structuredClone(event.holding));
        }
        break;
      }
      case "treasureGained":
        editActor(event).treasures.push(event.treasure);
        break;
      case "treasureSold":
        break;
      case "treasureReserved":
        removeTreasure(editActor(event), event.treasureId);
        break;
      case "treasureTraded": {
        const buyer = editPlayer(event.buyerSeat, "treasureTraded.buyerSeat");
        const seller = editPlayer(event.sellerSeat, "treasureTraded.sellerSeat");
        if (!event.fromReserve) removeTreasure(seller, event.treasureId);
        buyer.cash -= event.price;
        seller.cash += event.price;
        break;
      }
      case "treasureStolen":
        removeTreasure(editPlayer(event.victimSeat, event.kind), event.treasureId);
        break;
      case "cashChanged": {
        const player = editActor(event);
        player.cash += event.delta;
        if (player.cash < 0) throw new Error(`事件消费:${player.guohao} 的现金变更后小于零`);
        break;
      }
      case "skillGained":
        applySkillGain(editActor(event).heldSkills, event.skillId, event.replacedSkillId);
        break;
      case "skillFired": {
        const player = editActor(event);
        const borrowed = borrowedCardOf(event);
        if (borrowed !== undefined) {
          collectSiegeCard(next.jinnangDiscard, player, borrowed, event.handIndex);
          player.jinnangHandCount++;
        }
        applySkillFire(heldSkillOf(player, event.skillId), event.round, event.payerSeat);
        break;
      }
      case "skillActivated": {
        const player = editActor(event);
        next.pendingSkill = null;
        heldSkillOf(player, event.skillId).lastFiredRound = event.round;
        if (event.skillKind === "exchange") {
          applyExchangeDiscard(player, next.jinnangDiscard, event);
          player.jinnangHandCount -= event.discardedCardIds.length;
        }
        break;
      }
      case "jinnangDrawn": {
        const player = editActor(event);
        player.jinnangHandCount += event.count;
        if (event.cardIds !== undefined) player.jinnangHand.push(...event.cardIds);
        next.jinnangDeckCount -= event.count;
        break;
      }
      case "jinnangReshuffled":
        next.jinnangDeckCount += event.count;
        next.jinnangDiscard = [];
        break;
      case "jinnangTargetStepChanged": {
        const player = next.players[eventSeat(next.players, event)];
        if (event.seat !== next.activeIndex)
          throw new Error("事件消费:出牌目标段不属于当前行动座位");
        if ("pendingSkill" in event) {
          if (event.pendingSkill !== null) heldSkillOf(player, event.pendingSkill.skillId);
          next.pendingSkill = event.pendingSkill;
          break;
        }
        const pending = event.pendingJinnang;
        if (pending !== null && player.jinnangHand[pending.handIndex] !== pending.cardId)
          throw new Error(`事件消费:手牌位置 ${pending.handIndex} 无锦囊【${pending.cardId}】`);
        next.pendingJinnang = pending;
        break;
      }
      case "jinnangAnnounced":
        if (event.reaction !== true) {
          if (event.originalCardId !== undefined)
            next.trend = spendStratagem(next.trend, eventSeat(next.players, event), event.cardId);
          consumeCard(
            next,
            editActor(event),
            event.originalCardId === undefined ? event.cardId : event.originalCardId,
            event.handIndex,
          );
          next.pendingJinnang = null;
        }
        break;
      case "skillSwapOpened":
        next.turnPhase = "AwaitingSkillSwap";
        break;
      case "jinnangPhaseResumed":
        next.pendingJinnang = null;
        next.pendingSkill = null;
        break;
      case "reactionOpened":
        eventSeat(next.players, event);
        if (event.view.kind === "march") next.lastMove = event.view.path;
        next.pendingReaction = { seq: event.seq, view: event.view, answers: [] };
        break;
      case "reactionAnswered": {
        const pending = next.pendingReaction;
        if (pending === null) throw new Error("事件消费:反应应答缺少开窗公告");
        if ("use" in event) {
          const { use, cardId, handIndex } = event;
          pending.answers.push({
            seat: eventSeat(next.players, event),
            use,
            ...(cardId === undefined ? {} : { cardId }),
            ...(handIndex === undefined ? {} : { handIndex }),
          });
        }
        if (event.spentCards !== undefined) {
          for (const card of event.spentCards)
            consumeCard(next, editPlayer(card.seat, event.kind), card.cardId, card.handIndex);
          next.pendingReaction = null;
        }
        break;
      }
      case "jinnangInflicted":
        editPlayer(event.targetSeat, event.kind).skipNextDraw = true;
        break;
      case "dismantleResolved":
        if (event.discardedCardId !== null)
          consumeCard(
            next,
            editPlayer(event.targetSeat, event.kind),
            event.discardedCardId,
            event.handIndex,
          );
        break;
      case "turnDrawSkipped":
        editActor(event).skipNextDraw = false;
        break;
      case "playerBankrupt": {
        const player = editActor(event);
        player.isBankrupt = true;
        player.capitalIndex = -1;
        player.skipNextDraw = false;
        player.heldSkills = [];
        const { discardedCardIds } = event;
        if (
          discardedCardIds.length !== player.jinnangHandCount ||
          player.jinnangHand.some((id, index) => id !== discardedCardIds[index])
        )
          throw new Error("破产弃牌与持有锦囊不符");
        next.jinnangDiscard.push(...discardedCardIds);
        player.jinnangHand = [];
        player.jinnangHandCount = 0;
        break;
      }
      case "assetLiquidated": {
        const player = editActor(event);
        player.cash += event.amount;
        if (event.asset.kind === "property") removeHolding(player, event.asset.id);
        else removeTreasure(player, event.asset.id);
        break;
      }
      case "bankruptcySettled":
        editActor(event).cash = event.cashAfter;
        if (event.creditor !== null)
          editPlayer(event.creditor.seat, event.kind).cash = event.creditor.cashAfter;
        break;
      case "bankruptcySwept": {
        const player = editActor(event);
        player.cash = 0;
        player.treasures = [];
        if (event.creditor !== null) {
          const creditor = editPlayer(event.creditor.seat, event.kind);
          creditor.cash = event.creditor.cashAfter;
          creditor.treasures.push(...event.creditor.treasures);
        }
        break;
      }
      default: {
        const silent: Exclude<GameEventBody["kind"], FoldHandledKind> = event.kind;
        void silent;
      }
    }
  }
  if (next.players !== snapshot.players) {
    for (let seat = 0; seat < next.players.length; seat++) {
      const player = next.players[seat];
      if (player !== snapshot.players[seat]) player.netWorth = netWorth(player);
    }
  }
  return next;
}
