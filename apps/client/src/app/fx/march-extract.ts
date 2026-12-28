// 每批按实走路径定格棋子和沿途回执，掷骰与拦检游标跨批续接。
import type { BoardPos, MovePath } from "@dafung/core/engine/board";
import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import type { SeatPresentationState, SeatReaction } from "@dafung/core/protocol/seat-record";
import { tokenSlotOffset } from "@app/components/board/pawn-geometry";
import { tokenAnchorOf } from "./city-strike";
import { lastMarchRoad } from "./presentation";
import type {
  CapitalSupply,
  MarchArrival,
  MarchBonus,
  MarchInspection,
  MarchMoving,
  MarchRoll,
  MarchSegmentFrames,
  MarchStart,
  PresentationEvent,
} from "./presentation";

interface ExtractedMarch extends MarchRoll {
  from: number;
}

export interface MarchCursors {
  marchRoll: ExtractedMarch | null;
  marchBonuses: { turn: number; sources: MarchBonus[] } | null;
  marchInspection: { seat: number; turn: number; tileIndex: number } | null;
}

type ArrivalEvent = Extract<GameEvent, { kind: "marchArrived" | "capitalHalt" }>;

/** 实时读数和历史播报共用落点，亮牌和连线还需要拦停者的棋子和座位。 */
export function marchLanding({ board, players }: SeatPresentationState, event: ArrivalEvent) {
  const { tileIndex } = event;
  const arrival = {
    tileIndex,
    cityName: board.at(tileIndex).name,
    walked: event.path.traversed.length,
    capitalHalt: event.kind === "capitalHalt",
  };
  if (event.kind === "capitalHalt" || event.interceptedBy === undefined) return { arrival };
  const { seat, cardId } = event.interceptedBy;
  const { id, guohao } = eventSeatPlayer(players, seat, event.kind);
  return {
    arrival: { ...arrival, interceptedBy: { guohao, cardId } },
    interception: { seat, playerId: id, cardId },
  };
}

/** 逐帧坐标在提取拍定格，末格用棋子层同一套槽位公式。 */
function bakeMarchKeyframes(
  board: SeatPresentationState["board"],
  traversed: readonly number[],
  walked: number,
  start: MarchStart,
  slot: BoardPos,
): MarchSegmentFrames[] {
  const segments: MarchSegmentFrames[] = [];
  let prev = start.tileIndex;
  for (let index = walked; index < traversed.length; index++) {
    const tile = traversed[index];
    const isLast = index === traversed.length - 1;
    const a = board.positionOf(prev);
    const b = board.positionOf(tile);
    const dx = b.x - a.x + (isLast ? slot.x : 0) - (index === walked ? start.offset.x : 0);
    const dy = b.y - a.y + (isLast ? slot.y : 0) - (index === walked ? start.offset.y : 0);
    segments.push({
      from: prev,
      distance: Math.hypot(dx, dy),
      to: isLast ? { tileIndex: tile, offset: slot } : { tileIndex: tile },
    });
    prev = tile;
  }
  return segments;
}

/** 棋子位置只随本批事件推进。选都、出局、公开牌和铜钱都取同一刻的槽位。 */
export function createMarchExtractor(
  state: SeatPresentationState,
  events: readonly GameEvent[],
  cursors: MarchCursors,
  output: PresentationEvent[],
  prePositions: ReadonlyArray<number | null> | undefined,
  previousInspection: MarchInspection | null,
) {
  let arrivalReport: MarchArrival | null = null;
  const pre = (seat: number): number | null => prePositions?.[seat] ?? null;
  if (previousInspection !== null) {
    const { seat, turn, tileIndex, die, totalSteps } = previousInspection;
    const from = pre(seat);
    if (from === null) throw new Error("拦检摘要缺少本次行军起点");
    cursors.marchInspection = { seat, turn, tileIndex };
    if (cursors.marchRoll?.seat !== seat || cursors.marchRoll.turn !== turn) {
      cursors.marchRoll = { seat, turn, die, totalSteps, from };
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
  const marchActor = ({ from, ...roll }: ExtractedMarch) => {
    const { guohao, colorIndex } = state.players[roll.seat];
    return { ...roll, guohao, colorIndex, origin: from };
  };
  const moving = (roll: ExtractedMarch, approach: readonly number[]): MarchMoving => ({
    ...marchActor(roll),
    stage: "moving",
    walked: approach.length,
    approach,
  });
  const moveToken = (
    seat: number,
    { tileIndex, path }: { tileIndex: number; path: MovePath },
    roll: ExtractedMarch | null,
  ) => {
    const { from, traversed, landIndex } = path;
    if (landIndex !== tileIndex)
      throw new Error(`行军路径终点 #${landIndex} 与事件落点 #${tileIndex} 不一致`);
    // 每次拦检只公布到暂驻城的路径。已走前缀留作路迹，余段从上次暂驻城起步。
    const start = marchStart(seat);
    let walked = 0;
    if (start !== null && start.tileIndex !== from) {
      walked = traversed.indexOf(start.tileIndex) + 1;
      if (walked === 0) throw new Error(`行军挂起点 #${start.tileIndex} 不在重算路径上`);
    }
    tokens[seat].position = tileIndex;
    if (start !== null && walked < traversed.length) {
      if (roll) start.turn = roll.turn;
      const slot = tokenSlotOffset(tokens, tokens[seat]);
      const keyframes = bakeMarchKeyframes(board, traversed, walked, start, slot);
      if (walked === 0 && roll?.bonuses?.some(({ kind }) => kind === "jinnang"))
        keyframes[0].marchOrder = true;
      output.push({
        kind: "tokenMoved",
        playerId: tokens[seat].id,
        start,
        keyframes,
        ...(roll && { march: moving(roll, traversed.slice(0, walked)) }),
      });
    }
  };

  function rollDice(ev: Extract<GameEvent, { kind: "diceRolled" }>) {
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
    };
    cursors.marchRoll = roll;
    output.push({ kind: "diceRolled", die: ev.die, march: moving(roll, []) });
    for (const bonus of bonuses) {
      if (bonus.kind !== "skill") continue;
      const { seat, skillId, steps } = bonus;
      output.push({ kind: "passiveSkill", seat, skillId, steps });
    }
  }

  function arrive(ev: ArrivalEvent) {
    const seat = eventSeat(state.players, ev);
    const { arrival, interception } = marchLanding(state, ev);
    const roll = rollFor(seat, ev.turn);
    moveToken(seat, ev, roll);
    // 拦检收窗后可能还要走几格。走完余段才亮牌，指示线也取落位后的棋子槽位。
    if (interception !== undefined) {
      const { seat: owner, cardId, playerId } = interception;
      const from = tokenAnchor(owner);
      output.push({
        kind: "publicCards",
        turn: ev.turn,
        gameId: state.gameId,
        table: {
          kind: "inspection",
          sourceTileIndex: from.tileIndex,
          tileIndex: ev.tileIndex,
          response: { seat: owner, cardId },
          stage: "stopped",
          turn: ev.turn,
        },
        enter: "response",
        retire: true,
      });
      output.push({
        kind: "jinnangPlayed",
        playerId,
        cardId,
        lines: [{ from, to: tokenAnchor(seat) }],
      });
    }
    const ownCapital = arrival.capitalHalt || ev.tileIndex === ev.path.capitalIndex;
    if (roll !== null) {
      arrivalReport = {
        ...marchActor(roll),
        ...arrival,
        stage: "arrived",
        lastRoad: lastMarchRoad(ev.path),
        ...(interception === undefined &&
          cursors.marchInspection?.turn === ev.turn &&
          cursors.marchInspection.seat === seat && { resumed: true }),
        ownCapital,
      };
      output.push({ kind: "marchReadout", readout: arrivalReport });
    }
    if (ownCapital)
      output.push({ kind: "sealStamped", tileIndex: ev.tileIndex, char: "驻", sound: null });
    cursors.marchInspection = null;
    cursors.marchRoll = null;
  }

  function inspect(turn: number, view: Extract<SeatReaction["view"], { kind: "march" }>) {
    const { userSeat: seat, tileIndex, path } = view;
    const roll = rollFor(seat, turn);
    moveToken(seat, view, roll);
    cursors.marchInspection = { seat, turn, tileIndex };
    if (roll !== null)
      output.push({
        kind: "marchReadout",
        readout: {
          ...marchActor(roll),
          stage: "inspection",
          walked: path.traversed.length,
          approach: path.traversed.slice(),
          tileIndex,
          cityName: board.at(tileIndex).name,
        },
      });
  }

  function announce(ev: Extract<GameEvent, { kind: "jinnangAnnounced" }>) {
    // 自用的行军加成直接结算。只收公开出牌，不看手牌、弃牌堆或预选。
    const { effect } = jinnangCardOf(ev.cardId);
    if (effect.kind === "marchBonus") {
      const bonuses = bonusesFor(ev.turn);
      const order = bonuses.find((bonus) => bonus.kind === "jinnang" && bonus.cardId === ev.cardId);
      if (order) order.steps += effect.steps;
      else bonuses.push({ kind: "jinnang", cardId: ev.cardId, steps: effect.steps });
    }
  }

  function collectSkillBonus(ev: Extract<GameEvent, { kind: "skillFired" }>, seat: number) {
    const { skillId } = ev;
    const skill = skillById(skillId);
    if (ev.moment !== "BeforeMarch" || !isTriggerSkill(skill) || skill.effect !== "moveBonus")
      return false;
    const steps = skill.params?.steps;
    if (steps === undefined) throw new Error(`行军技能 ${skillId} 缺少增步`);
    bonusesFor(ev.turn).push({ kind: "skill", seat, skillId, steps });
    return true;
  }

  return {
    tokens,
    tokenAnchor,
    recordSupply(turn: number, seat: number, supply: CapitalSupply | undefined) {
      if (arrivalReport?.turn !== turn || arrivalReport.seat !== seat) return;
      if (!supply) throw new Error("都城补给缺少实际收入");
      arrivalReport.supply = supply;
    },
    rollDice,
    arrive,
    inspect,
    announce,
    collectSkillBonus,
    startTurn() {
      cursors.marchBonuses = null;
      cursors.marchInspection = null;
      cursors.marchRoll = null;
    },
  };
}
