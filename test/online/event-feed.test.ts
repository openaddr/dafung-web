// 演出暂存按到达顺序覆盖最新一批，重置时同步清空计数。
import { describe, it, expect } from "bun:test";
import { useNetStore } from "@app/store/netStore";
import type { GameEvent } from "@dafung/core/engine/game-events";

function ev(kind: string, extra: Record<string, unknown> = {}): GameEvent {
  // 测试事件只需形状(首部三件套 + kind);extra 模拟未来词汇扩展的未知字段透传。
  return { kind, seat: 0, round: 1, turn: 2, ...extra } as unknown as GameEvent;
}

describe("netStore.pushEventBatch(#390 事件批暂存)", () => {
  it("整批覆盖暂存,计数单调递增", () => {
    useNetStore.getState().reset();
    expect(useNetStore.getState().lastEvents).toBeNull();
    expect(useNetStore.getState().eventBatchSeq).toBe(0);

    useNetStore.getState().pushEventBatch([ev("diceRolled", { die: 3 })]);
    expect(useNetStore.getState().lastEvents).toHaveLength(1);
    expect(useNetStore.getState().eventBatchSeq).toBe(1);

    useNetStore
      .getState()
      .pushEventBatch([ev("turnStarted"), ev("marchArrived", { tileIndex: 5 })]);
    expect(useNetStore.getState().lastEvents).toHaveLength(2);
    expect(useNetStore.getState().eventBatchSeq).toBe(2);
  });

  it("空批容错:照存不炸,计数照进", () => {
    useNetStore.getState().reset();
    useNetStore.getState().pushEventBatch([]);
    expect(useNetStore.getState().lastEvents).toEqual([]);
    expect(useNetStore.getState().eventBatchSeq).toBe(1);
  });

  it("未知字段透传不炸(消息级容错:不校验、不裁剪)", () => {
    useNetStore.getState().reset();
    useNetStore
      .getState()
      .pushEventBatch([ev("capitalSelected", { tileIndex: 7, someFutureField: { x: 1 } })]);
    const stored = useNetStore.getState().lastEvents![0] as unknown as Record<string, unknown>;
    expect(stored["someFutureField"]).toEqual({ x: 1 });
  });

  it("reset 清空暂存与计数(退出联机防残留)", () => {
    useNetStore.getState().pushEventBatch([ev("gameStarted")]);
    useNetStore.getState().reset();
    expect(useNetStore.getState().lastEvents).toBeNull();
    expect(useNetStore.getState().eventBatchSeq).toBe(0);
  });
});
