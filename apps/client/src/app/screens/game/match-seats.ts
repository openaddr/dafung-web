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
import { visibleTreasurePlayers } from "@app/fx/settlement-reading";
import { useCapitalBoard } from "./useCapitalPick";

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
  const warlords = useMemo(() => {
    const visible = visibleTreasurePlayers(publicSeats, playback, pendingCards, pendingSeatChanges);
    return visible.map((player, seat) => {
      const prior = capitalBoard.capitals
        ? undefined
        : pendingSeatChanges.find(
            (row) => row.seat === seat && row.hand && row.seq !== openingDraw?.seq,
          )?.hand;
      return {
        ...player,
        cashHeld: cash.heldBalances.has(seat),
        jinnangHandCount: prior ? prior.count : player.jinnangHandCount,
        skipNextDraw: prior ? prior.skipNextDraw : players[seat].skipNextDraw,
      };
    });
  }, [
    capitalBoard.capitals,
    pendingSeatChanges,
    openingDraw,
    publicSeats,
    playback,
    pendingCards,
    players,
    cash,
  ]);
  return {
    capitalBoard,
    groups,
    cashGroups: cash.groups,
    pendingCashRounds: cash.pendingCashRounds,
    prizePending: cash.prizeCashPending || pendingSeatChanges.some((row) => row.prize),
    players,
    seatBoard,
    decisionBoard,
    tokenBoard,
    inspectionMarch,
    approaching,
    piles: approaching === undefined ? snapshot : approaching,
    marchTargetTileIndex:
      approaching && snapshot.marchTargetTileIndex === null
        ? approaching.targetTileIndex
        : snapshot.marchTargetTileIndex,
    selfPlayer,
    hand: approaching && stop.seat === selfSeat ? approaching.hand : hand,
    warlords,
    pendingSeatChanges,
    playback,
    progress,
  };
}

/** 副本可在接城前就记下领奖资格。原大势栏跟着实际归账，换席后仍可核对上回合。 */
export function expansionReceipt(
  groups: readonly PublicActionGroup[],
  { snapshot: { trend, turnNumber }, seat }: SeatView,
  { playback, progress, seatBoard, pendingSeatChanges }: ReturnType<typeof useMatchSeats>,
) {
  const active = trend && expansionOf(trend);
  if (trend && !active) return null;
  let received = active !== null && active[seat].rewardedCity !== null;
  const turn = progress === null ? turnNumber : progress.turn;
  const rewards: { city: string; seat: number; amount: number; turn: number }[] = [];
  for (const group of groups) {
    if (group.turn < turn - 1) break;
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
