import {
  EVENT_TIERS,
  eventSeat,
  eventSeatPlayer,
  type FoldHandledKind,
} from "../engine/event-tiers";
import type { GameEvent, GameEventBody } from "../engine/game-events";
import { netWorth } from "../engine/networth";
import type { SeatHero, SeatHolding, SeatPlayer, SeatSnapshot } from "./seat-record";

function holdingOf(player: SeatPlayer, propertyId: string): SeatHolding {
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

function heroSlot(player: SeatPlayer, heroId: string): SeatHero {
  const slot = player.heroes.find((hero) => hero.heroId === heroId);
  if (slot === undefined) throw new Error(`事件消费:${heroId} 不在 ${player.guohao} 麾下`);
  return slot;
}

function writeMark(slot: SeatHero, skillId: string, amount: number): void {
  const marks = { ...slot.marks };
  if (amount === 0) delete marks[skillId];
  else marks[skillId] = amount;
  if (Object.keys(marks).length === 0) delete slot.marks;
  else slot.marks = marks;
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
    players: structuredClone(snapshot.players),
    takenCapitalIndices: [...snapshot.takenCapitalIndices],
    jinnangDiscard: [...snapshot.jinnangDiscard],
    pendingReaction: structuredClone(snapshot.pendingReaction),
    events: [],
  };
  const { players } = next;
  const actor = (event: GameEvent) => players[eventSeat(players, event)];
  for (const event of events) {
    if (!Object.hasOwn(EVENT_TIERS, event.kind)) continue;
    next.round = event.round;
    next.turnNumber = event.turn;
    next.events.push(event.kind === "peekApplied" ? { ...event, hand: [] } : event);
    switch (event.kind) {
      case "gameStarted":
        next.activeIndex = eventSeat(players, event);
        next.roundAnchor = next.activeIndex;
        next.jinnangDeckCount = event.jinnangDeckCount;
        if (event.openingAssets.length !== players.length)
          throw new Error("事件消费:开局资产数量与座位数不符");
        for (const [seat, starting] of event.openingAssets.entries()) {
          players[seat].jinnangHandCount = starting.jinnangHandCount;
          players[seat].jinnangHand =
            starting.jinnangHand === undefined ? [] : [...starting.jinnangHand];
          players[seat].treasures = [...starting.treasures];
        }
        break;
      case "turnStarted":
        next.activeIndex = eventSeat(players, event);
        next.pendingJinnang = null;
        next.pendingSkill = null;
        next.pendingReaction = null;
        break;
      case "turnEnded":
        next.pendingJinnang = null;
        next.pendingSkill = null;
        break;
      case "roundStarted":
      case "roundEnded":
        next.roundAnchor = eventSeat(players, event);
        break;
      case "gameOver":
        next.isOver = true;
        next.winReason = event.reason;
        next.winner = event.reason === "aborted" ? null : actor(event).id;
        next.statistics = event.statistics;
        next.pendingReaction = null;
        break;
      case "diceRolled":
        next.lastRoll = { die: event.die };
        break;
      case "marchArrived":
      case "capitalHalt":
        actor(event).position = event.tileIndex;
        next.lastMove = event.path;
        break;
      case "landingResolved":
        eventSeat(players, event);
        break;
      case "capitalSelected": {
        const player = actor(event);
        player.cash -= event.cost;
        player.capitalIndex = event.tileIndex;
        player.position = event.tileIndex;
        player.properties.push(structuredClone(event.holding));
        next.takenCapitalIndices.push(event.tileIndex);
        break;
      }
      case "propertyBought": {
        const player = actor(event);
        player.cash -= event.price;
        player.properties.push(structuredClone(event.holding));
        break;
      }
      case "propertyUpgraded":
        Object.assign(holdingOf(actor(event), event.propertyId), structuredClone(event.holding));
        break;
      case "propertyDamaged": {
        const holding = holdingOf(actor(event), event.propertyId);
        holding.level = event.level;
        holding.defense = event.defense;
        holding.burning = event.burning;
        holding.damageRanking = event.damageRanking;
        break;
      }
      case "propertyDefenseRestored":
        holdingOf(actor(event), event.propertyId).defense = event.defense;
        break;
      case "propertyBurningChanged":
        holdingOf(actor(event), event.propertyId).burning = event.burning;
        break;
      case "propertyFortificationChanged": {
        const holding = holdingOf(actor(event), event.propertyId);
        if (event.fortification === null) delete holding.fortification;
        else holding.fortification = event.fortification;
        break;
      }
      case "cityDamageBonusChanged":
        eventSeat(players, event);
        next.cityDamageBonus = event.bonus;
        break;
      case "assetTransferred": {
        removeHolding(actor(event), event.propertyId);
        if (event.toSeat !== null) {
          if (event.holding === null) throw new Error("事件消费:城池易主缺少新持有记录");
          eventSeatPlayer(players, event.toSeat, event.kind).properties.push(
            structuredClone(event.holding),
          );
        }
        break;
      }
      case "treasureGained":
        actor(event).treasures.push(event.treasure);
        break;
      case "treasureSold":
        break;
      case "treasureReserved":
        removeTreasure(actor(event), event.treasureId);
        break;
      case "treasureTraded": {
        const buyer = eventSeatPlayer(players, event.buyerSeat, "treasureTraded.buyerSeat");
        const seller = eventSeatPlayer(players, event.sellerSeat, "treasureTraded.sellerSeat");
        if (!event.fromReserve) removeTreasure(seller, event.treasureId);
        buyer.cash -= event.price;
        seller.cash += event.price;
        break;
      }
      case "treasureStolen":
        removeTreasure(eventSeatPlayer(players, event.victimSeat, event.kind), event.treasureId);
        break;
      case "cashChanged": {
        const player = actor(event);
        player.cash += event.delta;
        if (player.cash < 0) throw new Error(`事件消费:${player.guohao} 的现金变更后小于零`);
        break;
      }
      case "heroRecruited":
        actor(event).heroes.push({ heroId: event.heroId, skillIds: event.skillIds, lastFired: {} });
        break;
      case "skillFired":
        heroSlot(actor(event), event.heroId).lastFired[event.skillId] = event.round;
        break;
      case "skillChoiceOpened": {
        const owner = actor(event);
        if (event.choice.ownerSeat !== event.seat)
          throw new Error("事件消费:待决技能的属主与事件座位不一致");
        next.pendingSkillChoices = [event.choice];
        if (event.marks !== null)
          writeMark(heroSlot(owner, event.choice.heroId), event.choice.skillId, event.marks);
        break;
      }
      case "skillMarksChanged":
        writeMark(heroSlot(actor(event), event.heroId), event.skillId, event.marks);
        break;
      case "skillChoiceAnswered": {
        const owner = actor(event);
        delete next.pendingSkillChoices;
        if (event.remainingMarks !== null)
          writeMark(heroSlot(owner, event.heroId), event.skillId, event.remainingMarks);
        if (event.targetSeat !== null) {
          if (event.skipTurns === null) throw new Error("事件消费:发动技能缺少目标回合数");
          eventSeatPlayer(players, event.targetSeat, event.kind).skipTurns = event.skipTurns;
        }
        break;
      }
      case "heroDismissed": {
        const player = actor(event);
        player.heroes.splice(player.heroes.indexOf(heroSlot(player, event.heroId)), 1);
        break;
      }
      case "skillLearned": {
        const learner = actor(event);
        heroSlot(learner, event.heroId).skillIds = event.skillIds;
        removeTreasure(learner, event.treasureId);
        break;
      }
      case "heroSkillActivated": {
        const player = actor(event);
        heroSlot(player, event.heroId).lastFired[event.skillId] = event.round;
        if (event.skillKind === "relief") player.cash -= event.cost;
        break;
      }
      case "jinnangDrawn": {
        const player = actor(event);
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
        const player = actor(event);
        const pending = event.pendingJinnang;
        if (event.seat !== next.activeIndex)
          throw new Error("事件消费:锦囊目标段不属于当前行动座位");
        if (pending !== null && player.jinnangHand[pending.handIndex] !== pending.cardId)
          throw new Error(`事件消费:手牌位置 ${pending.handIndex} 无锦囊【${pending.cardId}】`);
        next.pendingJinnang = pending;
        break;
      }
      case "jinnangAnnounced":
        if (event.reaction !== true) {
          consumeCard(next, actor(event), event.cardId, event.handIndex);
          next.pendingJinnang = null;
        }
        break;
      case "jinnangPhaseResumed":
        next.pendingJinnang = null;
        next.pendingSkill = null;
        break;
      case "reactionOpened":
        eventSeat(players, event);
        next.pendingReaction = { seq: event.seq, view: event.view, answers: [] };
        break;
      case "reactionAnswered": {
        const pending = next.pendingReaction;
        if (pending === null) throw new Error("事件消费:反应应答缺少开窗公告");
        const { use, cardId, handIndex, spentCards } = event;
        pending.answers.push({
          seat: eventSeat(players, event),
          use,
          ...(cardId === undefined ? {} : { cardId }),
          ...(handIndex === undefined ? {} : { handIndex }),
        });
        if (spentCards !== undefined) {
          for (const card of spentCards)
            consumeCard(
              next,
              eventSeatPlayer(players, card.seat, event.kind),
              card.cardId,
              card.handIndex,
            );
          next.pendingReaction = null;
        }
        break;
      }
      case "staminaChanged":
        actor(event).stamina += event.delta;
        break;
      case "exhaustionResolved": {
        const player = actor(event);
        player.resting = true;
        player.skipTurns += event.restTurns;
        break;
      }
      case "turnSkipped": {
        const player = actor(event);
        player.skipTurns--;
        if (player.skipTurns === 0) player.resting = false;
        break;
      }
      case "jinnangInflicted":
        eventSeatPlayer(players, event.targetSeat, event.kind).skipNextDraw = true;
        break;
      case "turnDrawSkipped":
        actor(event).skipNextDraw = false;
        break;
      case "playerBankrupt": {
        const player = actor(event);
        player.isBankrupt = true;
        player.capitalIndex = -1;
        player.skipNextDraw = false;
        player.heroes = [];
        next.jinnangDiscard.push(...player.jinnangHand);
        player.jinnangHand = [];
        player.jinnangHandCount = 0;
        break;
      }
      case "assetLiquidated": {
        const player = actor(event);
        player.cash += event.amount;
        if (event.asset.kind === "property") removeHolding(player, event.asset.id);
        else removeTreasure(player, event.asset.id);
        break;
      }
      case "bankruptcySettled":
        actor(event).cash = event.cashAfter;
        if (event.creditor !== null)
          eventSeatPlayer(players, event.creditor.seat, event.kind).cash = event.creditor.cashAfter;
        break;
      case "bankruptcySwept": {
        const player = actor(event);
        player.cash = 0;
        player.treasures = [];
        if (event.creditor !== null) {
          const creditor = eventSeatPlayer(players, event.creditor.seat, event.kind);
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
  for (const player of players) player.netWorth = netWorth(player);
  return next;
}
