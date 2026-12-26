import type {
  JinnangInteractionView,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { PawnTargets } from "@app/components/board/TokenLayer";
import type { GameSnapshot } from "@app/store/gameStore";
import type { useMatchSeats } from "./match-seats";

/** 席位格按座次、圆棋按棋子 ID 标记同一批候选，点按都提交对应座位。 */
export function seatTargetViews(
  targets: JinnangInteractionView["targets"],
  { decisionPoint, interactive }: SeatInteractionView<GameSnapshot>,
  { players, seatBoard }: Pick<ReturnType<typeof useMatchSeats>, "players" | "seatBoard">,
  pickTarget: (seat: number) => void,
) {
  if (targets === null || targets.domain !== "seat")
    return { seatTargets: undefined, pawnTargets: undefined };
  const seatTargets = {
    bySeat: new Map(
      players.map((_, seat) => {
        const candidate = targets.candidates.find((choice) => choice.id === seat);
        return [
          seat,
          {
            available: candidate?.available === true,
            selected: targets.selected.includes(seat),
            reason: candidate == null ? "不在本次影响范围" : candidate.reason,
          },
        ];
      }),
    ),
    locked: !interactive,
    onPick: pickTarget,
    onUnavailable: pickTarget,
  };
  const pawnTargets: PawnTargets | undefined =
    decisionPoint !== null
      ? {
          scope: decisionPoint,
          available: new Set(targets.available.map((option) => seatBoard.seats[option.id].id)),
          selected: new Set(targets.selected.map((seat) => seatBoard.seats[seat].id)),
          locked: !interactive,
          onPick: (id) => {
            const seat = seatBoard.seats.findIndex((player) => player.id === id);
            if (seat < 0) throw new Error(`找不到棋子 ${id} 的座位`);
            pickTarget(seat);
          },
        }
      : undefined;
  return { seatTargets, pawnTargets };
}
