// 席位格用跨快照现金差值显示收支，淡出时长取 --dur-fx。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Motion } from "@dafung/core/engine/theme";
import type { StrikeCashReceipt } from "@app/fx/city-strike";
import { useFxStore } from "@app/fx/fxStore";

/** 一条浮标:跨快照差值 + 自增 id(列表 key 与定时移除用)。 */
interface DeltaFloat extends StrikeCashReceipt {
  id: number;
  still: boolean;
  levy: boolean;
}

/**
 * 跨快照数值差值浮标:传入被展示的数值(null = 暂无数据,重置基准不浮)。
 * 值变化 → 生成一条 {id, delta},1.25s 后自行出列;hook 完全自持,调用方只渲染。
 */
export function useDeltaFloat(
  value: number | null,
  receipt: StrikeCashReceipt | null,
  reduced: boolean,
  seat: number,
): DeltaFloat[] {
  const baseline = useFxStore((s) => s.cashBaselineId);
  const levy = useFxStore((s) => s.levyReceipts.get(seat));
  const prevRef = useRef({ baseline, value, levy });
  const idRef = useRef(0);
  const [floats, setFloats] = useState<DeltaFloat[]>([]);
  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { baseline, value, levy };
    if (value === null || prev.baseline !== baseline) {
      setFloats((current) => (current.length === 0 ? current : []));
      return;
    }
    // 横征同拍的渔利可能抵消全部支出。按本次交接显示实扣，零款席也有明确结果。
    const collected = levy !== undefined && prev.levy !== levy;
    if (!collected && (prev.value === null || prev.value === value)) {
      // 保留当前收支。关闭减动后只让下一笔新收支起动。
      if (reduced)
        setFloats((current) =>
          current.length === 0 || current[0].still ? current : [{ ...current[0], still: true }],
        );
      return;
    }
    // 单独显示本次归账实收，避免把另一次都城失守或得银技能抵进同一拨。
    const change = collected ? levy : receipt === null ? { delta: value - prev.value! } : receipt;
    if (!collected && change.delta === 0) return;
    const id = ++idRef.current;
    setFloats([{ id, ...change, still: reduced, levy: collected }]);
  }, [value, receipt, baseline, reduced, levy]);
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
  guohao,
}: {
  floats: DeltaFloat[];
  fmt: (delta: number) => string;
  guohao: string;
}) {
  return (
    <>
      {floats.map((f) => (
        <span
          key={f.id}
          data-still={f.still || undefined}
          aria-hidden={!f.levy}
          role={f.levy ? "status" : undefined}
          aria-label={
            f.levy
              ? `${guohao}横征暴敛${f.delta > 0 ? "实收" : "实付"}${Math.abs(f.delta)}两`
              : undefined
          }
          className={"game-cash-float " + cashChangeClass(f.delta)}
        >
          {fmt(f.delta)}
        </span>
      ))}
    </>
  );
}
