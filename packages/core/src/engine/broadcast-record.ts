import type { LogEvent } from "./model";
import type { GameEngine } from "./authority";
import type { GameEvent, GameEventBase } from "./game-events";

/** 公开日志与非持有席只看摸牌数量、已宣布的牌和弃牌，不交付暗牌或实际牌位。 */
export function publicJinnangFact(
  event: Extract<
    GameEvent,
    {
      kind:
        | "jinnangDrawn"
        | "jinnangAnnounced"
        | "dismantleResolved"
        | "skillActivated"
        | "skillFired";
    }
  >,
) {
  if (event.kind === "skillActivated") {
    if (event.skillKind === "fireBlast") return event;
    const { handIndices: _positions, ...activation } = event;
    return activation;
  }
  if (event.kind === "jinnangDrawn") {
    const { cardIds: _cards, ...draw } = event;
    return draw;
  }
  const { handIndex: _position, ...fact } = event;
  return fact;
}

/** 拦停只公开城主与锦囊，持牌者以外的座位及战报均不保留牌位。 */
export function publicMarchArrival(event: Extract<GameEvent, { kind: "marchArrived" }>) {
  if (event.interceptedBy === undefined) return event;
  const { seat, cardId } = event.interceptedBy;
  return { ...event, interceptedBy: { seat, cardId } };
}

/** 历史只保留排版和结算需要的公开事实。回合和轮次沿用日志行，牌序以实际宣布为准。 */
export function broadcastFact(event: GameEvent) {
  switch (event.kind) {
    case "trendChanged":
      return event.pursuitFrom === undefined ? null : event;
    case "jinnangDrawn":
    case "jinnangAnnounced":
    case "dismantleResolved":
    case "skillActivated":
    case "skillFired":
      return publicJinnangFact(event);
    case "playerBankrupt": {
      // 副本按实时事件的弃牌顺序入堆。战报不保存破产前的手牌顺序。
      const { discardedCardIds: _discarded, ...departure } = event;
      return departure;
    }
    case "marchArrived":
      return publicMarchArrival(event);
    case "propertyBurningChanged":
      return event.burning === null ? event : null;
    case "propertyRejected":
      return event.reason === "maxed" ? event : null;
    case "landingResolved":
      return event.treasureVisitor === null ? null : event;
    case "assetTransferred":
      return event.conquest === undefined ? null : event;
    case "turnStarted":
    case "turnEnded":
    case "roundEnded":
    case "trendRestUnpaid":
    case "contestPrizeGranted":
    case "roundSkillDraftOpened":
    case "roundStarted":
    case "diceRolled":
    case "capitalHalt":
    case "skillGained":
    case "propertyBought":
    case "propertyUpgraded":
    case "propertyDamaged":
    case "propertyDefenseRestored":
    case "propertyShieldChanged":
    case "cashChanged":
    case "assetLiquidated":
    case "bankruptcySettled":
    case "treasureTradeSkipped":
    case "treasureReserved":
    case "treasureTraded":
    case "treasureGained":
    case "treasureReturnedToDeck":
    case "treasureStolen":
    case "treasureExplored":
    case "jinnangVoided":
    case "jinnangRestored":
    case "jinnangInflicted":
    case "jinnangExhausted":
    case "turnDrawSkipped":
    case "duelResolved":
      return event;
    default:
      return null;
  }
}

type FactBody<T> = T extends GameEventBase ? Omit<T, "round" | "turn"> : never;
export type BroadcastRecord = {
  /** 全局公开序号，不含权威行号、私选和未采用答复。 */
  seq: number;
} & FactBody<NonNullable<ReturnType<typeof broadcastFact>>>;

/** 播报既可读实时事件，也可读补回轮次、回合的公开记录。后者不能用来推进座位副本。 */
export type HistoricalBroadcastEvent = BroadcastRecord & Pick<GameEventBase, "round" | "turn">;
export type BroadcastEvent = GameEvent | HistoricalBroadcastEvent;

/** 一次同步转移独占一个事件数组。只合并本次尚未交付的相邻公开行，换批、恢复后绝不改旧行。 */
const currentLine = new WeakMap<GameEvent[], LogEvent>();

export function appendLogLine(game: GameEngine, line: LogEvent) {
  if (line.category !== "cmd" && line.category !== "room" && line.visibility !== "private") {
    const previous = currentLine.get(game.gameEvents);
    // 有些事实先于简报产生（掷骰、亮牌）。简报随后写入同一行。
    if (
      previous?.category === "broadcast" &&
      previous === game.log.at(-1) &&
      line.round === previous.round &&
      line.turn === previous.turn
    ) {
      line.broadcast = previous.broadcast;
      game.log.pop();
    }
    currentLine.set(game.gameEvents, line);
  }
  game.log.push(line);
}

export function recordBroadcast(game: GameEngine, event: GameEvent) {
  const fact = broadcastFact(event);
  if (fact === null) return;
  const { round, turn, ...body } = fact;
  let seq = 0;
  for (let i = game.log.length - 1; i >= 0; i--) {
    const previous = game.log[i].broadcast;
    if (previous !== undefined) {
      seq = previous[previous.length - 1].seq + 1;
      break;
    }
  }
  let line = currentLine.get(game.gameEvents);
  if (
    line === undefined ||
    line !== game.log.at(-1) ||
    line.round !== round ||
    line.turn !== turn
  ) {
    game.logEvent("broadcast", null, `第 ${round} 轮 · 第 ${turn} 回合播报`, fact.kind);
    line = game.log[game.log.length - 1];
  }
  (line.broadcast ??= []).push({ seq, ...body });
}
