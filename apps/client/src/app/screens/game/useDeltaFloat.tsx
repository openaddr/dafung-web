// 席位格用跨快照现金差值显示上浮金额，动画时长取 --dur-fx。
import { useEffect, useRef, useState } from "react";
import { Motion } from "@dafung/core/engine/theme";

/** 一条浮标:跨快照差值 + 自增 id(列表 key 与定时移除用)。 */
interface DeltaFloat {
  id: number;
  delta: number;
}

/**
 * 跨快照数值差值浮标:传入被展示的数值(null = 暂无数据,重置基准不浮)。
 * 值变化 → 生成一条 {id, delta},1.25s 后自行出列;hook 完全自持,调用方只渲染。
 */
export function useDeltaFloat(value: number | null, receipt: number | null): DeltaFloat[] {
  const prevRef = useRef<number | null>(null);
  const idRef = useRef(0);
  const [floats, setFloats] = useState<DeltaFloat[]>([]);
  useEffect(() => {
    if (value == null) {
      prevRef.current = null;
      return;
    }
    const prev = prevRef.current;
    prevRef.current = value;
    if (prev == null || prev === value) return;
    // 单独显示本次归账实收，避免把另一次都城失守或得银技能抵进同一拨。
    const delta = receipt === null ? value - prev : receipt;
    if (delta === 0) return;
    const id = ++idRef.current;
    setFloats([{ id, delta }]);
  }, [value, receipt]);
  useEffect(() => {
    if (floats.length === 0) return;
    const timer = setTimeout(() => {
      setFloats([]);
    }, Motion.dur.fx - 50); // 比 --dur-fx(1300ms)浮字动画提前 50ms 清理防闪尾(#117 评审收口)
    return () => clearTimeout(timer);
  }, [floats]);
  return floats;
}

/** 浮标锚定在现金金额右上，入账用现金色，出账用朱砂。 */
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
          aria-hidden="true"
          className={
            "game-cash-float pointer-events-none absolute -top-2 right-0 font-brush text-sm " +
            (f.delta > 0 ? "text-attr-cash" : "text-danger")
          }
        >
          {fmt(f.delta)}
        </span>
      ))}
    </>
  );
}
