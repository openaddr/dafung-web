import { useMemo } from "react";
import {
  readSeatBoard,
  readSeatDetails,
  type SeatBoardMap,
} from "@dafung/core/protocol/seat-queries";
import { useStablePlayers, type SeatView } from "@app/store/gameStore";
import { useFxStore } from "@app/fx/fxStore";
import { readCashVisibility } from "@app/fx/cash-visibility";
import { visibleCityPlayers } from "@app/fx/city-visibility";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { revealedCityAction } from "@app/fx/city-damage-history";
import { expansionOf } from "@dafung/core/engine/world-trend";
import { marchInspectionOf } from "@app/fx/presentation";
import { settlementCash, visibleTreasurePlayers } from "@app/fx/settlement-reading";
import { formatMoney } from "@dafung/core/engine/money";
import { useCapitalBoard } from "./useCapitalPick";

export interface SeatTrade {
  seq: number;
  delta: number;
  label: string;
}

/** 决策看本席副本，沙盘、席位格和查阅按同一批演出进度揭晓。 */
export function useMatchSeats(
  seatView: SeatView,
  map: SeatBoardMap,
  groups: readonly PublicActionGroup[],
) {
  const { snapshot, seat: selfSeat, decisionPoint, autopilotOn } = seatView;
  // 内容不变时复用座位状态和查询结果，供沙盘和查阅弹层共用。
  const capitalBoard = useCapitalBoard(seatView);
  const players = useStablePlayers(capitalBoard.players);
  const seatBoard = useMemo(() => readSeatBoard(players, map), [players, map]);
  const decisionBoard = useMemo(
    () =>
      capitalBoard.players === snapshot.players ? seatBoard : readSeatBoard(snapshot.players, map),
    [capitalBoard.players, snapshot.players, seatBoard, map],
  );
  const progress = useFxStore((s) => s.progress);
  const playback = useFxStore((s) => s.strike);
  const pendingCards = useFxStore((s) => s.pendingPublicCards);
  const pendingSeatChanges = useFxStore((s) => s.pendingSeatChanges);
  // 可操作时交还本席最新局面。只读期间，余段行军到达时才公开拦停者和落点。
  const stop =
    decisionPoint === null || autopilotOn
      ? pendingSeatChanges.find((row) => row.interception)
      : undefined;
  const approaching = stop?.interception;
  const supplies = useFxStore((s) => s.pendingSupplies);
  const cash = useMemo(
    () =>
      readCashVisibility(groups, players, {
        playback,
        progress,
        changes: pendingSeatChanges,
        supplies,
      }),
    [groups, players, playback, progress, pendingSeatChanges, supplies],
  );
  // 决策始终用权威城况。落「据」印前，沙盘与名下城池仍按进驻前显示。
  const visiblePlayers = useMemo(() => {
    const owners = visibleCityPlayers(players, playback, pendingSeatChanges);
    if (capitalBoard.capitals || !cash.heldBalances.size) return owners;
    return owners.map((player, seat) => {
      const held = cash.heldBalances.get(seat);
      return held === undefined ? player : { ...player, cash: held };
    });
  }, [players, playback, pendingSeatChanges, cash, capitalBoard.capitals]);
  const inspectionMarch = marchInspectionOf(snapshot);
  const inspectionSeat = approaching ? approaching.mover : inspectionMarch?.seat;
  const inspectionTile = approaching ? approaching.inspectionTile : inspectionMarch?.tileIndex;
  const tokenBoard = useMemo(() => {
    const visible = visiblePlayers === players ? seatBoard : readSeatBoard(visiblePlayers, map);
    if (inspectionSeat === undefined || inspectionTile === undefined) return visible;
    return {
      ...visible,
      seats: visible.seats.map((seat, index) =>
        index === inspectionSeat ? { ...seat, position: inspectionTile } : seat,
      ),
    };
  }, [seatBoard, visiblePlayers, players, map, inspectionSeat, inspectionTile]);
  // 挂载时已入座;座位缺位表示快照与座位表不一致,直取使接线错误暴露。
  const selfPlayer = players[selfSeat];
  const { warlords: publicSeats, hand } = useMemo(
    () => readSeatDetails(visiblePlayers, selfSeat),
    [visiblePlayers, selfSeat],
  );
  // 决策可先于上一回合的行军结束。本席开场摸牌随手牌架一起开放，制衡换入仍等第二拍。
  const openingDraw =
    !autopilotOn && seatView.decisionOptions?.kind === "playJinnang"
      ? groups
          .find((group) => group.kind === "turn" && group.turn === snapshot.turnNumber)
          ?.actions.find(
            ({ draw }) => draw?.origin === "turn" && draw.seat === selfSeat && draw.count !== null,
          )?.draw
      : undefined;
  // 成交补牌随交割揭晓。只交还这一笔的持牌前值，保留其他摸牌与扣牌的原顺序。
  const pendingHands = useMemo(
    () =>
      pendingSeatChanges.filter(({ hand, seq }) => {
        if (!hand) return false;
        if (hand.change.kind !== "handDraw") return true;
        return !cash.groups.some(({ actions }) =>
          actions.some(({ draw }) => draw?.origin === "trend-trade" && draw.seq === seq),
        );
      }),
    [pendingSeatChanges, cash.groups],
  );
  const handChanges = useMemo(
    () =>
      players.map((_, seat) =>
        capitalBoard.capitals
          ? undefined
          : pendingHands.find((row) => row.seat === seat && row.seq !== openingDraw?.seq),
      ),
    [capitalBoard.capitals, players, pendingHands, openingDraw],
  );
  const warlords = useMemo(() => {
    const visible = visibleTreasurePlayers(publicSeats, playback, pendingCards, pendingSeatChanges);
    // 只取已经揭晓的回执。变卖和得宝收益可能和交割同拍，不能用余额反推货款。
    const skillIncome = visible.map(() => new Map<number, number>());
    const latestTrade = new Map<number, SeatTrade>();
    for (const { actions } of cash.groups) {
      for (const { receipts, trade } of actions) {
        for (const row of receipts) {
          if (row.kind === "trade") {
            if (!trade) throw new Error("珍宝交割缺少公开序号");
            for (const { seat, amount } of settlementCash(row)) {
              const prior = latestTrade.get(seat);
              if (prior && prior.seq >= trade.seq) continue;
              const party =
                amount < 0
                  ? `向${players[row.sellerSeat].guohao}买入`
                  : `向${players[row.buyerSeat].guohao}卖出`;
              latestTrade.set(seat, {
                seq: trade.seq,
                delta: amount,
                label: `${players[seat].guohao}${party}${row.treasure.name}，${amount < 0 ? "实付" : "实收"} ${formatMoney(row.price)}`,
              });
            }
            continue;
          }
          if (row.kind !== "notice" || row.cashReason !== "skill") continue;
          if (row.seat === null || row.seq === undefined || row.figure?.kind !== "money")
            throw new Error("技能收入缺少席位、公开序号或金额");
          skillIncome[row.seat].set(row.seq, row.figure.amount);
        }
      }
    }
    return visible.map((player, seat) => {
      const prior = handChanges[seat]?.hand;
      return {
        ...player,
        cashHeld: cash.heldBalances.has(seat),
        skillIncome: skillIncome[seat],
        trade: latestTrade.get(seat),
        jinnangHandCount: prior ? prior.count : player.jinnangHandCount,
      };
    });
  }, [handChanges, pendingSeatChanges, publicSeats, playback, pendingCards, players, cash]);
  // 本席出牌和应答接手时，合法牌位立即可点。查阅期间牌列跟随追击、交割和轮末补给揭晓。
  const canUseHand =
    !autopilotOn &&
    decisionPoint !== null &&
    (seatView.decisionOptions?.kind === "playJinnang" ||
      seatView.decisionOptions?.kind === "respondReaction");
  const beforeBonus = canUseHand
    ? undefined
    : pendingHands.find((row) => row.seat === selfSeat && row.hand?.beforeBonus !== undefined)?.hand
        ?.beforeBonus;
  return {
    capitalBoard,
    groups,
    cashGroups: cash.groups,
    pendingCashRounds: cash.pendingCashRounds,
    players,
    visiblePlayers,
    seatBoard,
    decisionBoard,
    tokenBoard,
    inspectionMarch,
    approaching,
    piles: approaching === undefined ? snapshot : approaching,
    selfPlayer,
    hand: approaching && stop.seat === selfSeat ? approaching.hand : (beforeBonus ?? hand),
    handChanges,
    warlords,
    pendingSeatChanges,
    playback,
    progress,
  };
}

interface ExpansionTakeover {
  city: string;
  seat: number;
  /** 无主购入为 null。归座续收的单独银两回执没有交接过程。 */
  from: number | null | undefined;
  result: number | "开场已持有" | "本场已领";
}

/** 只看最近一次已揭晓的接城，同次连营逐城列出。副本可能提前记下本席领奖。 */
export function expansionReceipt(
  groups: readonly PublicActionGroup[],
  { snapshot: { trend, turnNumber }, seat }: SeatView,
  { playback, progress, seatBoard, pendingSeatChanges }: ReturnType<typeof useMatchSeats>,
) {
  if (trend === null) return null;
  const active = expansionOf(trend);
  if (active === null) return null;
  let received = active[seat].rewardedCity !== null;
  const turn = progress === null ? turnNumber : progress.turn;
  for (const group of groups) {
    if (group.turn < turn - 1 || group.round < trend.startRound) break;
    for (const action of group.actions) {
      if (!action.receipts.some((row) => row.kind === "city")) continue;
      const shown = revealedCityAction(action, playback, progress, pendingSeatChanges);
      // 同一席可以接连两城。第二城的「已领」也要等首城奖励随整组归账。
      if (
        !shown ||
        playback.pending.some(
          (item) => item.kind === "strikeResult" && item.strike === action.strike?.target,
        )
      ) {
        if (
          action.receipts.some(
            (row) =>
              row.kind === "city" &&
              row.cash.some((payment) => payment.kind === "expansion" && payment.seat === seat),
          )
        )
          received = false;
        continue;
      }
      const transfers: ExpansionTakeover[] = [];
      for (const row of shown.receipts) {
        if (row.kind !== "city") continue;
        const reward = row.cash.find((payment) => payment.kind === "expansion");
        const purchase = row.cash.some((payment) => payment.kind === "purchase");
        const { tile } = seatBoard.cities[row.tileIndex];
        const from = purchase ? null : row.conquest?.formerOwner;
        if (reward) {
          transfers.push({ city: tile.name, from, seat: reward.seat, result: reward.amount });
          continue;
        }
        if (!row.holding || from === undefined) continue;
        const recipient = row.holding.seat;
        const { openingCities, rewardedCity } = active[recipient];
        let result: ExpansionTakeover["result"];
        if (openingCities.includes(tile.propertyId)) result = "开场已持有";
        else if (rewardedCity !== null) result = "本场已领";
        else throw new Error(`开疆拓土缺少接城奖励：${tile.name}`);
        transfers.push({ city: tile.name, seat: recipient, from, result });
      }
      if (transfers.length) return { received, turn: group.turn, transfers };
    }
  }
  return received ? { received, turn, transfers: [] } : null;
}
