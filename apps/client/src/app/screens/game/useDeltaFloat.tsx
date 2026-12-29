// 席位格用跨快照现金差值显示上浮金额，动画时长取 --dur-fx。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Motion } from "@dafung/core/engine/theme";
import type { StrikeCashReceipt } from "@app/fx/city-strike";
import { useFxStore } from "@app/fx/fxStore";

/** 一条浮标:跨快照差值 + 自增 id(列表 key 与定时移除用)。 */
interface DeltaFloat extends StrikeCashReceipt {
  id: number;
  still: boolean;
}

/**
 * 跨快照数值差值浮标:传入被展示的数值(null = 暂无数据,重置基准不浮)。
 * 值变化 → 生成一条 {id, delta},1.25s 后自行出列;hook 完全自持,调用方只渲染。
 */
export function useDeltaFloat(
  value: number | null,
  receipt: StrikeCashReceipt | null,
  reduced: boolean,
): DeltaFloat[] {
  const baseline = useFxStore((s) => s.cashBaselineId);
  const prevRef = useRef({ baseline, value });
  const idRef = useRef(0);
  const [floats, setFloats] = useState<DeltaFloat[]>([]);
  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { baseline, value };
    if (value === null || prev.baseline !== baseline) {
      setFloats((current) => (current.length === 0 ? current : []));
      return;
    }
    if (prev.value === null || prev.value === value) {
      // 保留当前收支。关闭减动后只让下一笔新收支起动。
      if (reduced)
        setFloats((current) =>
          current.length === 0 || current[0].still ? current : [{ ...current[0], still: true }],
        );
      return;
    }
    // 单独显示本次归账实收，避免把另一次都城失守或得银技能抵进同一拨。
    const change = receipt === null ? { delta: value - prev.value } : receipt;
    if (change.delta === 0) return;
    const id = ++idRef.current;
    setFloats([{ id, ...change, still: reduced }]);
  }, [value, receipt, baseline, reduced]);
  useEffect(() => {
    if (floats.length === 0) return;
    const timer = setTimeout(() => {
      setFloats([]);
    }, Motion.dur.fx - 50); // 比 --dur-fx(1300ms)浮字动画提前 50ms 清理防闪尾(#117 评审收口)
    return () => clearTimeout(timer);
  }, [floats]);
  return floats;
}

/** 席位格和沙盘边缘共用收支色，净额为零时沿用静态读数的青绿。 */
export function cashChangeClass(delta: number) {
  return delta < 0 ? "text-danger" : "text-money";
}

/** 浮标占席位格内独立一行。 */
export function DeltaFloats({
  floats,
  fmt,
}: {
  floats: DeltaFloat[];
  fmt: (delta: number) => string;
}) {
  return (
    <>
      {floats.map((f) => (
        <span
          key={f.id}
          data-still={f.still || undefined}
          aria-hidden="true"
          className={"game-cash-float " + cashChangeClass(f.delta)}
        >
          {fmt(f.delta)}
        </span>
      ))}
    </>
  );
}
