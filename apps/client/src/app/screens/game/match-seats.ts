import { useMemo } from "react";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import {
  readSeatBoard,
  readSeatDetails,
  type SeatBoardMap,
} from "@dafung/core/protocol/seat-queries";
import { useStablePlayers, type GameSnapshot } from "@app/store/gameStore";
import { useFxStore } from "@app/fx/fxStore";
import { marchInspectionOf } from "@app/fx/presentation";
import { visibleTradePlayers } from "@app/fx/settlement-reading";
import { usePendingMarchDraws } from "@app/fx/useMarch";
import { useCapitalBoard } from "./useCapitalPick";

/** 决策看本席副本，沙盘、席位格和查阅按同一批演出进度揭晓。 */
export function useMatchSeats(seatView: SeatInteractionView<GameSnapshot>, map: SeatBoardMap) {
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
  // 决策始终用权威城况。落「据」印前，沙盘与名下城池仍按进驻前显示。
  const visiblePlayers = useMemo(() => {
    if (!progress) return players;
    const purchases = pendingSeatChanges.flatMap(({ seq, seat, purchase }) =>
      purchase && seq > progress.seq ? [{ seat, ...purchase }] : [],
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
  }, [players, progress, pendingSeatChanges]);
  const inspectionMarch = marchInspectionOf(snapshot);
  const inspectionSeat = inspectionMarch?.seat;
  const inspectionTile = inspectionMarch?.tileIndex;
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
  const warlords = useMemo(
    () => visibleTradePlayers(publicSeats, playback),
    [publicSeats, playback],
  );
  const pendingDraws = usePendingMarchDraws(selfPlayer.id);
  const visibleHand = useMemo(
    () => (pendingDraws === 0 ? hand : hand.slice(0, -pendingDraws)),
    [hand, pendingDraws],
  );
  // 权威手牌和决策始终取最新副本。席位格与读屏只提前交还需要即时操作的本席。
  const railPlayers = useMemo(() => {
    if (capitalBoard.capitals || !progress || !pendingSeatChanges.length) return warlords;
    return warlords.map((player, seat) => {
      if (seat === selfSeat && (pendingDraws > 0 || (decisionPoint !== null && !autopilotOn)))
        return player;
      let { jinnangHandCount, cash } = player;
      for (const change of pendingSeatChanges) {
        if (change.seq <= progress.seq || change.seat !== seat) continue;
        // 同席额外回合已交还旧摸牌，仍在途的行军会话只扣下一段未揭晓的牌。
        if (!progress.marching || progress.seat !== seat) jinnangHandCount -= change.hand;
        cash -= change.cash;
      }
      return { ...player, jinnangHandCount, cash };
    });
  }, [
    capitalBoard.capitals,
    progress,
    pendingSeatChanges,
    warlords,
    selfSeat,
    decisionPoint,
    autopilotOn,
    pendingDraws,
  ]);
  return {
    capitalBoard,
    players,
    seatBoard,
    decisionBoard,
    tokenBoard,
    inspectionMarch,
    selfPlayer,
    hand,
    visibleHand,
    warlords,
    railPlayers,
    playback,
    progress,
  };
}
