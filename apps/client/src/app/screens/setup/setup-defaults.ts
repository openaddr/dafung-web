// 单机准备、大厅和调试桥共用开局配置与偏好键。
import type { SeatConfig } from "@dafung/core/engine/authority";
import { STANDARD_SEAT_COUNT } from "@dafung/core/engine/constants";

export const MAP_PREF_KEY = "dafung.mapId";
export const GUOHAO_PREF_KEY = "dafung.guohao";
export const DEFAULT_TARGET_NET_WORTH = 15000;
export const TARGET_OPTIONS = [
  { value: 10000, label: "快速局" },
  { value: DEFAULT_TARGET_NET_WORTH, label: "标准局" },
  { value: 20000, label: "鏖战局" },
] as const;
export const DEFAULT_GUOHAO = "魏";

/** 座位表缺省形:首行真人(玩家1,自带国号),其余电脑。 */
export function defaultSetupSeats(
  guohao: string,
  seatCount: number = STANDARD_SEAT_COUNT,
): SeatConfig[] {
  const seats: SeatConfig[] = [{ name: "玩家1", isBot: false, guohao }];
  for (let i = 1; i < seatCount; i++) {
    seats.push({ name: `玩家${i + 1}`, isBot: true });
  }
  return seats;
}
