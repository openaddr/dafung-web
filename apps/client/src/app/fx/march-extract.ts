// 每批按实走路径定格棋子和沿途回执，掷骰与拦检游标跨批续接。
import type { BoardPos, MovePath } from "@dafung/core/engine/board";
import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import type { SeatPresentationState, SeatReaction } from "@dafung/core/protocol/seat-record";
import { tokenSlotOffset } from "@app/components/board/pawn-geometry";
import { recordMatchNotice, type createCitySettlementCursor } from "./city-settlement";
import { tokenAnchorOf } from "./city-strike";
import { remainingMarchPath } from "./orchestrator";
import { lastMarchRoad, sameMarchArrival } from "./presentation";
import type {
  CapitalSupply,
  FxSink,
  MarchArrival,
  MarchBonus,
  MarchCityDraw,
  MarchInspection,
  MarchMoving,
  MarchRoll,
  MarchSegmentFrames,
  MarchStart,
  PresentationEvent,
} from "./presentation";
import { openMarchBatch } from "./useMarch";

interface ExtractedMarch extends MarchRoll {
  from: number;
  passedDraws: readonly MarchCityDraw[];
}

type MarchDrawCue = NonNullable<MarchSegmentFrames["cityDraw"]>;

export interface MarchCursors {
  marchRoll: ExtractedMarch | null;
  marchBonuses: { turn: number; sources: MarchBonus[] } | null;
  marchInspection: { seat: number; turn: number; tileIndex: number } | null;
}

export function createMarchCursors(): MarchCursors {
  return {
    marchRoll: null,
    marchBonuses: null,
    marchInspection: null,
  };
}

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

/** 按事件自带的 MovePath 逐段生成行军关键帧，合并批内的各段独立定位。
 *  拦检后只播从暂驻城到落点的余段。批首位置未知或已经到达时跳过。 */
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
  if (path.landIndex !== ev.tileIndex)
    throw new Error(`行军路径终点 #${path.landIndex} 与事件落点 #${ev.tileIndex} 不一致`);
  // 同一批可能有多次移动，批尾棋子位置不能代表中途落点。
  if (start === null) return null;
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

/** 棋子位置只随本批事件推进。选都、出局、公开牌和铜钱都取同一刻的槽位。 */
export function createMarchExtractor(
  state: SeatPresentationState,
  events: readonly GameEvent[],
  cursors: MarchCursors & { citySettlement: ReturnType<typeof createCitySettlementCursor> },
  output: PresentationEvent[],
  prePositions: ReadonlyArray<number | null> | undefined,
  previousInspection: MarchInspection | null,
) {
  const passedCityDraws: { seat: number; turn: number; cue: MarchDrawCue }[] = [];
  const drawSound = { kind: "sound", event: "jinnangDraw" } as const;
  let arrivalDrawCovered = false;
  let arrivalReport: MarchArrival | null = null;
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
      if (playSound && cue.audible) output.push(drawSound);
      recordMatchNotice(cursors.citySettlement, turn, {
        text: `${state.players[seat].guohao} · ${cue.cityName} · 锦囊 +${cue.count}`,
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
    if (march !== null) output.push(march);
    if (roll === null) showUnpairedDraws(draws, march === null);
    else if (march === null && arrivalDrawCovered) output.push(drawSound);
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
      passedDraws: [],
    };
    cursors.marchRoll = roll;
    output.push({ kind: "diceRolled", die: ev.die, march: moving(roll, []) });
    for (const bonus of bonuses) {
      if (bonus.kind !== "skill") continue;
      const { seat, skillId, steps } = bonus;
      output.push({ kind: "passiveSkill", seat, skillId, steps });
    }
  }

  function arrive(
    ev: Extract<GameEvent, { kind: "marchArrived" | "capitalHalt" }>,
    i: number,
    note: () => void,
  ) {
    const seat = eventSeat(state.players, ev);
    const interception = ev.kind === "marchArrived" ? ev.interceptedBy : undefined;
    let interceptedBy: MarchArrival["interceptedBy"];
    if (interception !== undefined) {
      const owner = eventSeatPlayer(state.players, interception.seat, ev.kind);
      interceptedBy = { guohao: owner.guohao, cardId: interception.cardId };
      output.push({
        kind: "jinnangPlayed",
        playerId: owner.id,
        cardId: interception.cardId,
        lines: [{ from: tokenAnchor(interception.seat), to: tokenAnchor(seat) }],
      });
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
    moveToken(seat, { path, tileIndex }, turn);
    cursors.marchInspection = { seat, turn, tileIndex };
    if (roll !== null)
      output.push({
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

  function draw(
    ev: Extract<GameEvent, { kind: "jinnangDrawn" }>,
    selfSeat: number | null,
    note: () => void,
  ) {
    const seat = eventSeat(state.players, ev);
    const ownDraw = seat === selfSeat;
    if (ev.reason === "turnStart") {
      if (ownDraw) output.push(drawSound);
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
        else output.push(drawSound);
      }
      if (!arrival) note();
    }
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
    draw,
    announce,
    collectSkillBonus,
    startTurn() {
      cursors.marchBonuses = null;
      cursors.marchInspection = null;
      cursors.marchRoll = null;
    },
    finish() {
      if (passedCityDraws.length > 0) {
        showUnpairedDraws(passedCityDraws, true);
        output.push({ kind: "citySettlement", readout: cursors.citySettlement.readout });
      }
    },
  };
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
