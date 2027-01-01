// 席位只补间已经揭晓的读数。攻城奖励从归账拍起滚动，主动查阅或交接时撤销旧帧。
import { useLayoutEffect, useRef } from "react";
import { TESTIDS } from "@app/screens/game/testids";
import { useFxStore } from "./fxStore";
import type { SkillIncomeSource } from "./presentation";
import { UI } from "./timings";

/** 只读触发拍，算步加成、后续作废和珍宝后来转手都不改写这笔收入。 */
export function skillIncomeLabel(source: SkillIncomeSource): string {
  switch (source.kind) {
    case "city":
      return source.name;
    case "die":
      return `${source.guohao}掷 ${source.die}`;
    case "card":
      return source.cardId;
    case "loss":
      return source.capital === undefined
        ? `${source.guohao}−${source.amount}`
        : `${source.capital}失守`;
    case "treasure":
      return source.treasure.name;
  }
}

/** 大额阈值(#764 口径「小额 ~500ms / 大额 ~900ms」的分界):|Δ| 达此值走长档。 */
export const CASH_COUNT_LARGE_AT = 1000;

const countMs = (delta: number): number =>
  Math.abs(delta) >= CASH_COUNT_LARGE_AT ? UI.cashCountLargeMs : UI.cashCountSmallMs;

/** --ease-out 语义的 JS 镜像(cubic-bezier(0.22,1,0.36,1) 的标准 ease-out 近似)。 */
const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;

export function seatRail(): Element {
  const rail = document.querySelector(`[data-testid="${TESTIDS.seatRail}"]`);
  if (!rail) throw new Error("席位条不在对局屏");
  return rail;
}

/** 左翼只沿竖向滚动。国号或现金已被裁切时，不把飞行落点移给相邻席。 */
export function visibleSeatAnchor(rail: Element, anchor: Element): DOMRect | null {
  const rect = anchor.getBoundingClientRect();
  if (rail.scrollHeight > rail.clientHeight) {
    const bounds = rail.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) return null;
  }
  return rect;
}

function seatCashEl(seat: number): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-testid="${TESTIDS.seatCash(seat)}"]`);
  // 席位格与对局屏同挂同卸,数字 span 缺席 = 接线 bug,炸出不兜底(零兜底)。
  if (!el) throw new Error(`seat-cash:席位 #${seat} 的现金数字元素不存在(接线 bug)`);
  return el;
}

export function useSeatCash(
  seat: number,
  cash: number,
  mode: "live" | "held" | "reward",
  reduced: boolean,
): void {
  const baseline = useFxStore((s) => s.cashBaselineId);
  const previous = useRef(baseline);
  const shown = useRef(cash);
  const wasHeld = useRef(false);
  // 回都和访客落地可合批，React 首次渲染交易时可能已经看不到待收补给。
  useLayoutEffect(
    () =>
      useFxStore.subscribe(
        (s) => s.pendingSupplies,
        (supplies) => {
          if (supplies.some((entry) => entry.seat === seat)) wasHeld.current = true;
        },
      ),
    [seat],
  );
  useLayoutEffect(() => {
    const released = wasHeld.current;
    wasHeld.current = mode !== "live";
    const reset = previous.current !== baseline;
    previous.current = baseline;
    const from = shown.current;
    if (!reset && !reduced && cash === from) return;
    const el = seatCashEl(seat);
    if (reset || reduced) el.classList.remove("fx-cash-glow");
    if (reset || mode === "held" || (mode === "live" && released) || reduced) {
      el.textContent = String(cash);
      shown.current = cash;
      return;
    }
    const ms = countMs(cash - from);
    const start = performance.now();
    el.textContent = String(from);
    let raf = requestAnimationFrame(step);
    function step(now: number) {
      // 首帧时间戳可能早于本次归账的 performance.now()，这时仍显示原余额。
      const t = Math.min(1, Math.max(0, now - start) / ms);
      shown.current = Math.round(from + (cash - from) * easeOutCubic(t));
      el.textContent = String(shown.current);
      if (t < 1) raf = requestAnimationFrame(step);
    }
    return () => cancelAnimationFrame(raf);
  }, [seat, cash, mode, baseline, reduced]);
}

/** 每枚铜钱抵达时在原位点亮余额，滚数照常进行。 */
export function highlightSeatCash(seat: number): void {
  const el = seatCashEl(seat);
  el.classList.remove("fx-cash-glow");
  void el.offsetWidth; // 重排一次复位动画:同名类连挂两次也能重播
  el.classList.add("fx-cash-glow");
}
