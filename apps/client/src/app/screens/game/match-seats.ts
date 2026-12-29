import { useMemo } from "react";
import {
  readSeatBoard,
  readSeatDetails,
  type SeatBoardMap,
} from "@dafung/core/protocol/seat-queries";
import { useStablePlayers, type SeatView } from "@app/store/gameStore";
import { useFxStore } from "@app/fx/fxStore";
import { pendingHoldings, pendingStrikeCash } from "@app/fx/city-strike";
import type { BroadcastGroup } from "@app/fx/recent-broadcast";
import { revealedCityAction } from "@app/fx/city-damage-history";
import { expansionOf } from "@dafung/core/engine/world-trend";
import { marchInspectionOf } from "@app/fx/presentation";
import { visibleTradePlayers } from "@app/fx/settlement-reading";
import { useCapitalBoard } from "./useCapitalPick";

/** 决策看本席副本，沙盘、席位格和查阅按同一批演出进度揭晓。 */
export function useMatchSeats(seatView: SeatView, map: SeatBoardMap) {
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
  const pendingSeatChanges = useFxStore((s) => s.pendingSeatChanges);
  // 可操作时交还本席最新局面。只读期间，余段行军到达时才公开拦停者和落点。
  const stop =
    decisionPoint === null || autopilotOn
      ? pendingSeatChanges.find((row) => row.interception)
      : undefined;
  const approaching = stop?.interception;
  // 决策始终用权威城况。落「据」印前，沙盘与名下城池仍按进驻前显示。
  const visiblePlayers = useMemo(() => {
    const purchases = pendingSeatChanges.flatMap(({ seat, purchase }) =>
      purchase ? [{ seat, ...purchase }] : [],
    );
    const before = pendingHoldings(playback);
    if (!purchases.length && !before.size) return players;
    return players.map((player, seat) => {
      const pending = purchases.filter((row) => row.seat === seat);
      const properties = player.properties.filter((city) => !before.has(city.propertyId));
      for (const prior of before.values()) if (prior.seat === seat) properties.push(prior.holding);
      return {
        ...player,
        cash: pending.length ? pending[0].cashBefore : player.cash,
        properties: properties.filter(
          (city) => !pending.some((row) => row.propertyId === city.propertyId),
        ),
      };
    });
  }, [players, pendingSeatChanges, playback]);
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
  const supplies = useFxStore((s) => s.pendingSupplies);
  const warlords = useMemo(() => {
    const visible = visibleTradePlayers(publicSeats, playback);
    if (
      capitalBoard.capitals ||
      (!pendingSeatChanges.length && !playback.pending.length && !supplies.length)
    )
      return visible;
    return visible.map((player, seat) => {
      const changes = pendingSeatChanges.filter((row) => row.seat === seat);
      const prior = approaching && changes.find((row) => row.interception)?.hand;
      const supply = supplies.find((entry) => entry.seat === seat);
      const purchase = changes.find((row) => row.purchase)?.purchase;
      // 与席位格共用交割前的绝对余额。行军途经另按离城逐笔揭晓。
      const held = pendingStrikeCash(playback, seat, supply, purchase);
      let cash = held === null ? player.cash : held;
      for (const change of changes) {
        const pass = change.passed?.source;
        if (held === null) {
          if (pass || seat !== selfSeat || decisionPoint === null || autopilotOn)
            cash -= change.cash;
        } else if (pass?.kind === "city") {
          // 同回合只有落地成交、旧火和轮末收益的前值包含离城收入。更早的在途余额不能重复扣。
          const { turn } = pass.march;
          const before = playback.pending.filter(
            (item) =>
              item.turn < turn ||
              (item.turn === turn &&
                (item.kind === "levy" ||
                  item.kind === "sellerChange" ||
                  (item.kind === "strikeResult" && item.loss?.origin !== "burning"))),
          );
          if (
            !supply &&
            !purchase &&
            pendingStrikeCash({ ...playback, pending: before }, seat) === null
          )
            cash -= change.cash;
        }
      }
      return { ...player, cash, ...(prior && { jinnangHandCount: prior.count }) };
    });
  }, [
    publicSeats,
    playback,
    approaching,
    pendingSeatChanges,
    supplies,
    selfSeat,
    decisionPoint,
    autopilotOn,
    capitalBoard.capitals,
  ]);
  // 本席手牌立即可用。其他席的摸牌与出牌随公开播报揭晓，读屏沿用同一读数。
  const railPlayers = useMemo(() => {
    return warlords.map((player, seat) => {
      let { skipNextDraw } = players[seat];
      let { jinnangHandCount } = player;
      if (!capitalBoard.capitals) {
        const prior = pendingSeatChanges.find((row) => row.seat === seat && row.hand)?.hand;
        if (prior) {
          if (seat !== selfSeat) jinnangHandCount = prior.count;
          skipNextDraw = prior.skipNextDraw;
        }
      }
      return { ...player, jinnangHandCount, skipNextDraw };
    });
  }, [capitalBoard.capitals, pendingSeatChanges, warlords, players, selfSeat]);
  return {
    capitalBoard,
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
    railPlayers,
    pendingSeatChanges,
    playback,
    progress,
  };
}

/** 副本可在接城前就记下领奖资格。原大势栏跟着实际归账，换席后仍可核对上回合。 */
export function expansionReceipt(
  groups: readonly BroadcastGroup[],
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
