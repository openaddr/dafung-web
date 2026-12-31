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
  const handChanges = useMemo(
    () =>
      players.map((_, seat) =>
        capitalBoard.capitals
          ? undefined
          : pendingSeatChanges.find(
              (row) => row.seat === seat && row.hand && row.seq !== openingDraw?.seq,
            ),
      ),
    [capitalBoard.capitals, players, pendingSeatChanges, openingDraw],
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
  return {
    capitalBoard,
    groups,
    cashGroups: cash.groups,
    pendingCashRounds: cash.pendingCashRounds,
    players,
    seatBoard,
    decisionBoard,
    tokenBoard,
    inspectionMarch,
    approaching,
    piles: approaching === undefined ? snapshot : approaching,
    selfPlayer,
    hand: approaching && stop.seat === selfSeat ? approaching.hand : hand,
    handChanges,
    warlords,
    pendingSeatChanges,
    playback,
    progress,
  };
}

/** 副本可在接城前就记下领奖资格。活动期间跟着实际归账，换席后仍可核对上回合。 */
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
  const rewards: { city: string; seat: number; amount: number; turn: number }[] = [];
  for (const group of groups) {
    if (group.turn < turn - 1 || group.round < trend.startRound) break;
    for (const action of group.actions) {
      for (const row of action.receipts) {
        if (row.kind !== "city") continue;
        const reward = row.cash.find((payment) => payment.kind === "expansion");
        if (!reward) continue;
        const shown = revealedCityAction(action, playback, progress, pendingSeatChanges);
        if (
          !shown ||
          !shown.receipts.some(
            (entry) =>
              entry.kind === "city" &&
              entry.id === row.id &&
              entry.cash.some((payment) => payment.kind === "expansion"),
          )
        ) {
          if (reward.seat === seat) received = false;
          continue;
        }
        if (!rewards.length || rewards[0].turn === group.turn)
          rewards.push({
            city: seatBoard.cities[row.tileIndex].tile.name,
            seat: reward.seat,
            amount: reward.amount,
            turn: group.turn,
          });
      }
    }
  }
  return received || rewards.length ? { received, rewards } : null;
}
