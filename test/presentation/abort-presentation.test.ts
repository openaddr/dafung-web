// 作废面板由终局相位驱动挂载，作废事件提取时保持静默。
import { describe, it, expect } from "bun:test";
import { extractBatchEvents } from "../../apps/client/src/app/fx/event-extract";
import type { PresentationEvent } from "../../apps/client/src/app/fx/presentation";
import { makePresentationEngine as makeEngine, finishSetup } from "../guanzhong-opening";

describe("异常终局演出(#642 abortGame → fx 提取器)", () => {
  it("gameOver(reason=aborted) 不播胜利音", () => {
    const e = makeEngine();
    finishSetup(e);
    e.abortGame("测试作废:驱动链死亡出口");
    const out: PresentationEvent[] = extractBatchEvents(e, e.gameEvents);
    expect(out.some((ev) => ev.kind === "sound" && ev.event === "victory")).toBe(false);
  });
});
