import type { GameEngine } from "./authority";
import { emitGameEvent } from "./game-events";
import { drawableJinnangCount, type JinnangPiles } from "./jinnang";
import { drawJinnangCards } from "./jinnang-execution";
import { cashAfterGain, formatMoney } from "./money";
import { treasureRecordOf, type TreasureRecord } from "./player-record";
import type { GameSnapshot } from "./snapshot";
import { guidePriceOf } from "./treasures";
import { resumeAfterContest } from "./turn-end";

const CONTEST_CASH = 1000;
const CONTEST_JINNANG_COUNT = 7;
const CONTEST_TREASURE_MIN_PRICE = 1000;
const NO_CARDS = `牌库和弃牌堆合计不足 ${CONTEST_JINNANG_COUNT} 张`;
const NO_TREASURES = `没有指导价合计达 ${formatMoney(CONTEST_TREASURE_MIN_PRICE)}的 3 件珍宝`;

type CashPrize = { readonly kind: "cash"; readonly cash: number };
type JinnangPrize = { readonly kind: "jinnang"; readonly count: number };
type TreasurePrize = { readonly kind: "treasure"; readonly treasures: readonly TreasureRecord[] };
type ContestPrize = CashPrize | JinnangPrize | TreasurePrize;
type Candidate<T> = T & { readonly unavailableReason: string | null };

/** 下标对应确认命令。只有待领取期间才有候选，锦囊牌面在确认后才抽取。 */
export type ContestPrizes = readonly [
  Candidate<CashPrize>,
  Candidate<JinnangPrize>,
  Candidate<TreasurePrize>,
];
export type ContestPrizeReceipt = ContestPrize & { readonly seat: number };
export type ChooseContestPrize = { type: "chooseContestPrize"; index: number };

export function contestWinner(g: GameEngine): number {
  const contest = g.trendContest;
  if (contest?.phase !== "finished" || contest.winnerSeat === null)
    throw new Error("竞赛领奖缺少获奖席");
  return contest.winnerSeat;
}

export function requireContestPrizes(prizes: ContestPrizes | null): ContestPrizes {
  if (!Array.isArray(prizes) || prizes.length !== 3) throw new Error("竞赛领奖缺少三项候选");
  const [cash, cards, treasure] = prizes;
  if (
    cash?.kind !== "cash" ||
    !validPrize(cash) ||
    cash.unavailableReason !== null ||
    cards?.kind !== "jinnang" ||
    !validPrize(cards) ||
    (cards.unavailableReason !== null && cards.unavailableReason !== NO_CARDS) ||
    treasure?.kind !== "treasure" ||
    !validPrize(treasure) ||
    (treasure.unavailableReason !== null && treasure.unavailableReason !== NO_TREASURES) ||
    (cards.unavailableReason !== null && treasure.unavailableReason !== null)
  )
    throw new Error("竞赛领奖候选与发放规则不符");
  return prizes;
}

/** 只遍历实例下标递增的三件组，同名不同件各占一个位置。 */
function visitTreasureGroups(
  prices: readonly number[],
  visit: (a: number, b: number, c: number) => void,
): void {
  for (let a = 0; a < prices.length - 2; a++) {
    for (let b = a + 1; b < prices.length - 1; b++) {
      const remaining = CONTEST_TREASURE_MIN_PRICE - prices[a] - prices[b];
      for (let c = b + 1; c < prices.length; c++) {
        if (prices[c] >= remaining) visit(a, b, c);
      }
    }
  }
}

function treasureGroupCount(prices: readonly number[]): number {
  let count = 0;
  visitTreasureGroups(prices, () => count++);
  return count;
}

/** 首遍数出合格组合，按等宽区间抽一个序号。再遍历一次，只保留抽中的三件。 */
function drawTreasurePrize(g: GameEngine): TreasureRecord[] {
  const deck = g.treasureDeck;
  const prices = deck.map(({ level }) => guidePriceOf(level));
  const count = treasureGroupCount(prices);
  if (count === 0) return [];
  let index = Math.floor(g.dice.nextFloat() * count);
  const selected: TreasureRecord[] = [];
  visitTreasureGroups(prices, (a, b, c) => {
    if (index-- === 0) selected.push(deck[a], deck[b], deck[c]);
  });
  return selected.map(treasureRecordOf);
}

function canAwardJinnang(g: JinnangPiles): boolean {
  return drawableJinnangCount(g) >= CONTEST_JINNANG_COUNT;
}

export function openContestPrize(g: GameEngine): void {
  const cash: CashPrize = { kind: "cash", cash: CONTEST_CASH };
  const treasures = drawTreasurePrize(g);
  const hasCards = canAwardJinnang(g);
  if (!hasCards && treasures.length === 0) return grantContestPrize(g, cash);
  g.contestPrizes = [
    { ...cash, unavailableReason: null },
    {
      kind: "jinnang",
      count: CONTEST_JINNANG_COUNT,
      unavailableReason: hasCards ? null : NO_CARDS,
    },
    { kind: "treasure", treasures, unavailableReason: treasures.length ? null : NO_TREASURES },
  ];
  g.turnPhase = "AwaitingContestPrize";
}

function validPrizeTreasure(t: TreasureRecord): boolean {
  if (
    typeof t?.id !== "string" ||
    t.id.length === 0 ||
    typeof t.name !== "string" ||
    ("desc" in t && typeof t.desc !== "string") ||
    !Number.isSafeInteger(t.level)
  )
    return false;
  const publicFields = treasureRecordOf(t);
  return Object.keys(t).every((key) => Object.hasOwn(publicFields, key));
}

/** 已领回执可以跨轮保留，玩家此后可能已卖出或失去珍宝。 */
function validPrize(prize: ContestPrizes[number] | ContestPrizeReceipt): boolean {
  // 两个奖品字段加候选的不可选原因或回执的获奖席，禁止夹带锦囊牌面。
  if (Object.keys(prize).length !== 3) return false;
  switch (prize.kind) {
    case "cash":
      return prize.cash === CONTEST_CASH;
    case "jinnang":
      return prize.count === CONTEST_JINNANG_COUNT;
    case "treasure": {
      const { treasures } = prize;
      if (!Array.isArray(treasures)) return false;
      if ("unavailableReason" in prize && prize.unavailableReason !== null)
        return treasures.length === 0;
      return (
        treasures.length === 3 &&
        Array.from(treasures).every(validPrizeTreasure) &&
        new Set(treasures.map(({ id }) => id)).size === 3 &&
        treasures.reduce((sum, t) => sum + guidePriceOf(t.level), 0) >= CONTEST_TREASURE_MIN_PRICE
      );
    }
    default:
      return false;
  }
}

function matchesDeck(deck: TreasureRecord[], treasures: readonly TreasureRecord[]): boolean {
  if (treasures.length === 0)
    return treasureGroupCount(deck.map(({ level }) => guidePriceOf(level))) === 0;
  return treasures.every((t) =>
    deck.some(
      (item) =>
        item.id === t.id && item.level === t.level && item.name === t.name && item.desc === t.desc,
    ),
  );
}

/** 已锁定获奖席的竞赛必须保存领奖决策或到账结果。作废局可能中止在确认前。 */
export function validateContestPrizeSnapshot(s: GameSnapshot): void {
  const { trendContest, contestPrizes, contestPrize } = s;
  const pending = s.turnPhase === "AwaitingContestPrize";
  if (!pending && contestPrizes !== null) throw new Error("竞赛领奖已结束，不能保留候选");
  if (trendContest?.phase !== "finished" || trendContest.winnerSeat === null) {
    if (pending || contestPrize !== null) throw new Error("竞赛领奖缺少获奖席");
    return;
  }
  const { winnerSeat } = trendContest;
  if (pending) {
    const [, cards, treasure] = requireContestPrizes(contestPrizes);
    if (
      s.phase !== "Playing" ||
      s.isOver ||
      s.round !== trendContest.endRound ||
      s.decisionOwner !== winnerSeat ||
      s.players[winnerSeat].isBankrupt ||
      (cards.unavailableReason === null) !== canAwardJinnang(s) ||
      !matchesDeck(s.treasureDeck, treasure.treasures) ||
      contestPrize !== null
    )
      throw new Error("竞赛领奖待办与本场结果或候选不符");
    return;
  }
  if (s.phase === "GameOver" && s.winReason === "aborted" && contestPrize === null) return;
  if (contestPrize?.seat !== winnerSeat || !validPrize(contestPrize))
    throw new Error("竞赛领奖回执与本场结果或候选不符");
}

export function contestPrizeUnavailableReason(
  prizes: ContestPrizes | null,
  index: number,
): string | null {
  if (prizes === null || !Number.isSafeInteger(index) || index < 0 || index >= prizes.length)
    return "请选择本次竞赛提供的奖励";
  return prizes[index].unavailableReason;
}

export function chooseContestPrize(g: GameEngine, index: number): string | void {
  if (g.turnPhase !== "AwaitingContestPrize") return "当前没有待领取的竞赛奖励";
  const prizes = requireContestPrizes(g.contestPrizes);
  const reason = contestPrizeUnavailableReason(prizes, index);
  if (reason !== null) return reason;
  const { unavailableReason: _, ...prize } = prizes[index];
  grantContestPrize(g, prize);
}

function describePrize(prize: ContestPrize): string {
  switch (prize.kind) {
    case "cash":
      return formatMoney(prize.cash);
    case "jinnang":
      return `${prize.count} 张锦囊`;
    case "treasure":
      return prize.treasures.map(({ name }) => `「${name}」`).join("、");
  }
}

function grantContestPrize(g: GameEngine, prize: ContestPrize): void {
  const seat = contestWinner(g);
  const player = g.players[seat];
  const name = g.trendContest!.name;
  g.contestPrizes = null;
  g.turnPhase = "EndTurn";
  g.logEvent(
    "system",
    player.guohao,
    `${player.guohao} 领取「${name}」奖励 ${describePrize(prize)}`,
    `contestPrize player=${player.id} prize=${JSON.stringify(prize)}`,
    prize.kind === "cash" ? prize.cash : undefined,
  );
  emitGameEvent(g, seat, { kind: "contestPrizeGranted", prize: { ...prize, seat } });
  switch (prize.kind) {
    case "cash":
      player.cash = cashAfterGain(player.cash, prize.cash, name);
      emitGameEvent(g, seat, {
        kind: "cashChanged",
        reason: "contest-prize",
        delta: prize.cash,
        cashAfter: player.cash,
      });
      g.dispatchMoment("CashGained", { subject: seat, amount: prize.cash });
      break;
    case "jinnang": {
      const cardIds = drawJinnangCards(g, seat, prize.count);
      emitGameEvent(g, seat, {
        kind: "jinnangDrawn",
        origin: "contest-prize",
        count: cardIds.length,
        cardIds,
      });
      break;
    }
    case "treasure":
      for (const { id } of prize.treasures) {
        const index = g.treasureDeck.findIndex((item) => item.id === id);
        if (index < 0) throw new Error(`竞赛领奖缺少珍宝 ${id}`);
        player.treasures.push(g.treasureDeck.splice(index, 1)[0]);
        g.dispatchMoment("TreasureGained", { subject: seat, treasureId: id });
      }
      break;
  }
  resumeAfterContest(g);
}
