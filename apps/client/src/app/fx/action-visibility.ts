import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { WarReportEntry } from "@dafung/core/protocol/seat-queries";
import { strikeFrames, type StrikePlayback } from "./city-strike";
import { cityStage } from "./city-visibility";
import { visibleDraw } from "./hand-draw";
import { tradeIncomePayment } from "./settlement-reading";
import { actionCounterChain } from "./counter-chain";
import type { ActionProgress, SeatChange } from "./presentation";
import type { PublicAction, PublicActionGroup } from "./public-actions";

function pendingCounter(action: PublicAction, through: number) {
  if (action.verdict) return action.verdict.seq > through && !action.verdict.reading?.aborted;
  if (action.lastSeq <= through) return false;
  const chain = actionCounterChain(action);
  return chain !== undefined && chain.links.at(-1)!.card.seq > through;
}

/** 整批已收录，按队列进度只读已经开始播放的行动。实扣与到账仍按各自回执分拍揭晓。 */
export function visibleActions(
  groups: readonly PublicActionGroup[],
  progress: ActionProgress | null,
) {
  if (!progress) return groups;
  return groups.flatMap((group) => {
    const actions = group.actions.filter((action) => action.id <= progress.actionId);
    if (!actions.length) return [];
    return actions.length === group.actions.length ? group : { ...group, actions };
  });
}

/** 同笔交割的买家得宝和货款同拍，各席的渔翁得利另飞铜钱。
 * 摘要重读后用原行动保留的付款对象认领，实收与随后触发各有一个公开序号。 */
function pendingTradeIncome(action: PublicAction, { pending }: StrikePlayback) {
  if (!pending.length || action.source.kind !== "trade") return [];
  const held = [];
  for (const row of action.receipts) {
    if (row.kind !== "notice" || row.trigger?.loss?.payment.kind !== "treasureTraded") continue;
    if (!action.trade || row.seq === undefined) throw new Error("技能实收缺少成交回执或公开序号");
    if (
      pending.some(
        (entry) =>
          entry.kind === "sellerChange" &&
          entry.seat === row.seat &&
          tradeIncomePayment(entry, action.trade),
      )
    )
      held.push(row.seq);
  }
  return held;
}

/** 轮次、实际回合和公开行号各自单调，第一条越界的记录起都要等待队列推进。 */
export function pendingWarReportEntry(
  log: SeatSnapshot["log"],
  groups: readonly PublicActionGroup[],
  progress: ActionProgress,
  broadcastOffsets: readonly number[],
) {
  const action = groups
    .flatMap((group) => group.actions)
    .find((row) => row.id === progress.actionId);
  // 识破各环与原计、拦停与掷骰各自共用行动号。战报要等对应的牌亮出。
  const exchanging = action?.draw?.origin === "exchange" && action.draw.seq > progress.seq;
  const through =
    action &&
    !exchanging &&
    !action.march?.arrival?.interceptedBy &&
    !pendingCounter(action, progress.seq)
      ? Math.max(progress.seq, action.lastSeq)
      : progress.seq;
  const last = broadcastOffsets[Math.min(through, broadcastOffsets.length - 1)];
  // 同一行的首个事实已公开就可阅读该行。制衡逐张摸牌和洗回只有末行带入手
  // 序号，先停在已公开的弃置行，其他行动继续读到下一行公开事实之前。
  const next = last === undefined ? 0 : log[last].broadcast!.at(-1)!.seq + 1;
  // 反识破的等待简报没有单独的公开序号，跟着它前面的出牌行一起揭晓。
  const end = exchanging && last !== undefined ? last + 1 : broadcastOffsets[next];
  return ({ offset, round }: WarReportEntry) =>
    (end !== undefined && offset >= end) ||
    round > progress.round ||
    log[offset].turn > progress.turn;
}

/** 战报的一行有时同时交代扣防、攻陷和接手人，等该行涉及的城都揭晓。
 * 后续分奖简报可没有新的公开事件，沿同一行动等到实际归账。 */
export function visibleWarReport(
  entries: WarReportEntry[],
  log: SeatSnapshot["log"],
  groups: readonly PublicActionGroup[],
  playback: StrikePlayback,
  changes: readonly SeatChange[],
) {
  const pendingSkills = new Set(changes.filter((row) => row.passed).map((row) => row.seq + 1));
  if (!playback.pending.length && !pendingSkills.size) return entries;
  const hidden = new Set<number>();
  const revealedCities = new Set<number>();
  const pendingTrades = new Set(
    playback.pending.filter((row) => row.kind === "treasureTraded").map((row) => row.turn),
  );
  for (const group of groups) {
    for (const action of group.actions) {
      for (const seq of pendingTradeIncome(action, playback)) pendingSkills.add(seq + 1);
      const visible = strikeAtFrame(action, playback);
      if (visible === action) continue;
      const cities = action.receipts.filter((row) => row.kind === "city");
      if (
        action.strike &&
        cities.length &&
        visible.receipts.filter((row) => row.kind === "city").length === cities.length
      )
        revealedCities.add(action.strike.seq);
      const start = action.strike?.seq ?? action.levy?.seq ?? action.trade?.seq ?? action.id;
      for (let seq = start; seq <= action.lastSeq; seq++) hidden.add(seq);
    }
  }
  // 实收行挂触发事实，下一行才是该技能简报。不要遮住挂着后续扣款的上一笔触发。
  if (pendingSkills.size) {
    const hiddenRows = new Set<number>();
    for (const { offset } of entries) {
      if (
        log[offset].broadcast?.some(
          (fact) => fact.kind === "skillFired" && pendingSkills.has(fact.seq),
        )
      ) {
        hiddenRows.add(offset);
        hiddenRows.add(offset + 1);
      }
    }
    entries = entries.filter(({ offset }) => !hiddenRows.has(offset));
  }
  if (!hidden.size && !pendingTrades.size) return entries;
  let pendingTurn: number | null = null;
  return entries.filter(({ offset }) => {
    const { broadcast, turn, amount, category } = log[offset];
    // 每个实际回合只落格一次。交割后的双向记账可无公开事件，也可能挂着
    // 回合结束，两行都等卖家实收。落格时已公开的交易选项不带金额。
    if (category === "trade" && pendingTrades.has(turn) && amount !== undefined) return false;
    if (broadcast) {
      const last = broadcast.at(-1)!;
      pendingTurn = last.kind === "cashChanged" && hidden.has(last.seq) ? turn : null;
      // 收付记录可挂在主判词所在行，主判词与首条城况一起揭晓。
      return (
        broadcast.some(({ seq }) => revealedCities.has(seq)) ||
        !broadcast.some(({ seq }) => hidden.has(seq))
      );
    }
    return pendingTurn !== turn || amount === undefined;
  });
}

/** 折叠时保留整项回执。摘要和已打开的明细随实际命中、归账揭晓。 */
export function visibleStrikeAction(
  action: PublicAction,
  playback: StrikePlayback,
  progressSeq?: number,
): PublicAction {
  if (progressSeq !== undefined && pendingCounter(action, progressSeq)) {
    // 实扣、弃牌和城况同属原计，终判前只公开已经入叠的部分。
    return {
      ...action,
      receipts: (action.verdict ? action.verdict.before : action.receipts).filter(
        (row) => row.kind !== "notice" || row.seq === undefined || row.seq <= progressSeq,
      ),
      verdict: undefined,
      draw: undefined,
      strike: undefined,
      levy: undefined,
      scoring: action.scoring?.filter(({ seq }) => seq <= progressSeq),
    };
  }
  const visible = strikeAtFrame(action, playback);
  const draw = visibleDraw(action, progressSeq, playback.pending);
  const heldIncome = pendingTradeIncome(visible, playback);
  if (
    !heldIncome.length &&
    visible === action &&
    draw === action.draw &&
    (progressSeq === undefined || progressSeq >= action.lastSeq)
  )
    return action;
  // 空城计先于扣防入账，草船借箭又晚于命中。摘要和明细共用各自的揭晓时点。
  const receipts = visible.receipts.filter((row) => {
    if (row.kind !== "notice") return true;
    if (heldIncome.some((seq) => row.seq === seq || row.seq === seq + 1)) return false;
    if (action.draw && row.seq === action.draw.seq) return draw !== undefined;
    const { outcome } = row;
    if (outcome?.kind === "protection")
      return visible.receipts.some(
        (city) => city.kind === "city" && city.tileIndex === outcome.tileIndex,
      );
    if (outcome?.kind !== "borrow" || progressSeq === undefined) return true;
    if (row.seq === undefined) throw new Error("草船借箭缺少收牌序号");
    return row.seq <= progressSeq;
  });
  return receipts.length === visible.receipts.length && draw === visible.draw
    ? visible
    : { ...visible, receipts, draw };
}

function strikeAtFrame(action: PublicAction, { pending, frame }: StrikePlayback): PublicAction {
  // 保留交割前已公开的变卖与升级，收付和后续技能摘要等卖家的铜钱抵达。
  const { trade } = action;
  if (
    trade &&
    pending.some((row) => row.kind === "treasureTraded" && row.payment === trade.payment)
  )
    action = { ...action, receipts: trade.before };
  const { levy } = action;
  if (levy && pending.some((item) => item.kind === "levy" && item.first === levy.first))
    return { ...action, receipts: levy.before };
  if (
    action.receipts.some(
      (row) =>
        row.kind === "round" &&
        pending.some((item) => item.kind === "cityIncome" && item.round === row.number),
    )
  )
    return { ...action, receipts: action.receipts.filter((row) => row.kind !== "round") };
  const { strike } = action;
  if (
    !strike ||
    !pending.some((item) => item.kind === "strikeResult" && item.strike === strike.target)
  )
    return action;
  // 公道买卖的升级与交割可跨批。升级待播只延后城况，收付始终取实际交割回执。
  if (action.source.kind === "trade")
    return {
      ...action,
      tradeUpgrade: undefined,
      receipts: action.receipts.filter((row) => row.kind !== "city"),
    };
  if (frame?.group && frame.group.cities[0].strike === strike.target) {
    const cities = strikeFrames(frame);
    const receipts = action.receipts
      .filter((row) => {
        if (row.kind !== "city") return true;
        const city = cities.find(({ strike }) => strike.tileIndex === row.tileIndex);
        return cityStage(city, true) === "revealed";
      })
      .map((row) =>
        row.kind === "city"
          ? { ...row, cash: row.cash.filter(({ kind }) => kind === "capitalLoss") }
          : row,
      );
    return { ...action, receipts };
  }
  const hit = frame?.strike === strike.target && cityStage(frame, false) === "revealed";
  const receipts = hit
    ? action.receipts.map((row) => {
        if (row.kind !== "city") return row;
        const cash =
          frame.stage === "retained"
            ? row.cash.filter((payment) => payment.kind === "capitalLoss")
            : [];
        return { ...row, cash };
      })
    : strike.before.filter((row) => row.kind === "notice");
  return { ...action, receipts };
}

/** 公道买卖挂债后，沙盘与播报继续按同一实际回合的升级进度显示。 */
export function visibleTradeUpgrade(
  groups: readonly PublicActionGroup[],
  turn: number,
  playback: StrikePlayback,
) {
  const trade = groups
    .find((group) => group.kind === "turn" && group.turn === turn)
    ?.actions.find((action) => action.tradeUpgrade);
  return trade && visibleStrikeAction(trade, playback).tradeUpgrade;
}
