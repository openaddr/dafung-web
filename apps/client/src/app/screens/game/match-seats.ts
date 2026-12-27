import { useMemo } from "react";
import {
  readSeatBoard,
  readSeatDetails,
  type SeatBoardMap,
} from "@dafung/core/protocol/seat-queries";
import { useStablePlayers, type SeatView } from "@app/store/gameStore";
import { useFxStore } from "@app/fx/fxStore";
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
    if (!purchases.length) return players;
    return players.map((player, seat) => {
      const pending = purchases.filter((row) => row.seat === seat);
      if (!pending.length) return player;
      return {
        ...player,
        cash: pending[0].cashBefore,
        properties: player.properties.filter(
          (city) => !pending.some((row) => row.propertyId === city.propertyId),
        ),
      };
    });
  }, [players, pendingSeatChanges]);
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
  const playback = useFxStore((s) => s.strike);
  const warlords = useMemo(() => {
    const visible = visibleTradePlayers(publicSeats, playback);
    if (!approaching) return visible;
    return visible.map((player, seat) => {
      const prior = pendingSeatChanges.find((row) => row.seat === seat && row.interception)?.hand;
      return prior ? { ...player, jinnangHandCount: prior.count } : player;
    });
  }, [publicSeats, playback, approaching, pendingSeatChanges]);
  // 本席手牌立即可用。其他席的摸牌与出牌随公开播报揭晓，读屏沿用同一读数。
  const railPlayers = useMemo(() => {
    return warlords.map((player, seat) => {
      let { skipNextDraw } = players[seat];
      let { jinnangHandCount, cash } = player;
      if (!capitalBoard.capitals) {
        const prior = pendingSeatChanges.find((row) => row.seat === seat && row.hand)?.hand;
        if (prior) {
          if (seat !== selfSeat) jinnangHandCount = prior.count;
          skipNextDraw = prior.skipNextDraw;
        }
        if (seat !== selfSeat || decisionPoint === null || autopilotOn)
          for (const change of pendingSeatChanges) if (change.seat === seat) cash -= change.cash;
      }
      return { ...player, jinnangHandCount, skipNextDraw, cash };
    });
  }, [
    capitalBoard.capitals,
    pendingSeatChanges,
    warlords,
    players,
    selfSeat,
    decisionPoint,
    autopilotOn,
  ]);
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
    playback,
    progress,
  };
}
