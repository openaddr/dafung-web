// 设置屏缺省单源(#1211 QC 抽取):SoloSetupScreen(旅程)与 registry.seedSolo(调试桥
// 快路径)共用同一组缺省——防两路开出不同的缺省局(字面量第二配置,#1201 同族陷阱)。
// 纯常量与纯函数,零 React 依赖,桥可安全引用。
import type { SeatConfig } from "@dafung/core/engine/authority";
import { STANDARD_SEAT_COUNT } from "@dafung/core/engine/constants";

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
