import { act } from "react";
import { withGlobal } from "@sinonjs/fake-timers";
import { nextFrame } from "@app/fx/timings";

/** 接线层的时间边界:ensureHappyDom 后、挂组件前安装;先卸组件再 restore。
 *  happy-dom 注册后 window === globalThis,两种 timeout 写法共用一个时钟。
 *  可同步推进单调时间以验证截止时刻。Date、rAF 与 React 调度器仍走原生通路。 */
export function installControlledClock({ monotonic = false } = {}) {
  const clock = withGlobal(globalThis).install({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      ...(monotonic ? (["performance"] as const) : []),
    ],
  });

  async function advance(ms: number, { stalled = false } = {}): Promise<void> {
    await act(async () => {
      // 模拟主线程阻塞后恢复，到期的回调到恢复那一刻才有机会执行。
      if (stalled) clock.jump(ms);
      else clock.tick(ms);
      // Bun 原生让步不捕获 happy-dom Window 的计时器；后者可能属于已关闭的前一文件。
      await Bun.sleep(0);
    });
  }

  return {
    advance,
    /** 给中途揭晓的读数一次刷新，余下的停留仍计入同一段时间。 */
    async advanceWithPaint(ms: number, paintAt: number) {
      await advance(paintAt);
      await act(async () => nextFrame());
      await advance(ms - paintAt);
    },
    /** 按可绘制帧推进单调时钟。单次长停仍用 advance(ms, { stalled: true })。 */
    async frames(ms: number) {
      const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await act(async () => {
        await paint();
        while (ms > 0) {
          const step = Math.min(32, ms);
          clock.tick(step);
          await paint();
          ms -= step;
        }
      });
    },
    /** 只让过当前拍的宏任务/零延迟任务,不跨越业务延时。 */
    settle: () => advance(0),
    /** 组件卸载已执行自身清理后还原原生计时器,不 runAll、不全局清空计时器。 */
    restore: () => clock.uninstall(),
  };
}
