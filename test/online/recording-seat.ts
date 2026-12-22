import { createMemorySocketPair } from "@dafung/core/room/memory-transport";

/** 使用真实内存端点，交付确认和同步回调顺序与单机相同。 */
export function recordingSeat(seat: number, receive: (frame: string) => void) {
  const pair = createMemorySocketPair(seat);
  pair.client.onMessage(receive);
  return pair.host;
}
