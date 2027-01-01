// 席位格用跨快照现金差值显示收支，淡出时长取 --dur-fx。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CASH_FEEDBACK_MS } from "@app/fx/cash-lead";
import type { StrikeCashReceipt } from "@app/fx/city-strike";
import { SeatReward } from "@app/fx/CityRewardMarks";
import { useFxStore } from "@app/fx/fxStore";
import type { SeatTrade } from "./match-seats";

/** 一条浮标:跨快照差值 + 自增 id(列表 key 与定时移除用)。 */
interface DeltaFloat extends StrikeCashReceipt {
  id: number;
  still: boolean;
  levy: boolean;
  /** 屏外取原始 delta。格内金额在归账时剔除已交给技名的实收，不随技名撤下再补一份。 */
  seatAmount: number | null;
  tradeLabel?: string;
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
  skillIncome: ReadonlyMap<number, number>,
  trade?: SeatTrade,
): DeltaFloat[] {
  const baseline = useFxStore((s) => s.cashBaselineId);
  const levy = useFxStore((s) => s.levyReceipts.get(seat));
  const prevRef = useRef({ baseline, value, levy, skillIncome, trade });
  const idRef = useRef(0);
  const [floats, setFloats] = useState<DeltaFloat[]>([]);
  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { baseline, value, levy, skillIncome, trade };
    if (value === null || prev.baseline !== baseline) {
      setFloats((current) => (current.length === 0 ? current : []));
      return;
    }
    // 横征同拍的渔翁得利可能抵消全部支出。按本次交接显示实扣，零款席也有明确结果。
    const collected = levy !== undefined && prev.levy !== levy;
    const delivered =
      trade && (!prev.trade || trade.seq > prev.trade.seq) && !collected && receipt === null;
    if (delivered) {
      setFloats([
        {
          id: ++idRef.current,
          delta: trade.delta,
          tradeLabel: trade.label,
          still: reduced,
          levy: false,
          seatAmount: trade.delta,
        },
      ]);
      return;
    }
    // 专项回执已独立计数。其余同拍收支仅拆出这次新揭晓的技能收入。
    const skill = useFxStore.getState().seatSkills.get(seat);
    let skillCash = 0;
    if (!collected && receipt === null && skill) {
      for (const seq of skill.cashSeqs) {
        const amount = skillIncome.get(seq);
        if (amount !== undefined && !prev.skillIncome.has(seq)) skillCash += amount;
      }
    }
    if (!collected && (prev.value === null || (prev.value === value && !skillCash))) {
      // 保留当前收支。关闭减动后只让下一笔新收支起动。
      if (reduced)
        setFloats((current) =>
          current.length === 0 || current[0].still ? current : [{ ...current[0], still: true }],
        );
      return;
    }
    // 单独显示本次归账实收，避免把另一次都城失守或得银技能抵进同一拨。
    const change = collected ? levy : receipt === null ? { delta: value - prev.value! } : receipt;
    if (!collected && change.delta === 0 && !skillCash) return;
    const id = ++idRef.current;
    // 前一笔补给等还在原位时，独立技能已有技名与金额，不能挤掉它或重置停留时间。
    const skillOnly = skillCash > 0 && change.delta === skillCash;
    const seatAmount = skillOnly ? null : change.delta - skillCash;
    const next = { id, ...change, still: reduced, levy: collected, seatAmount };
    setFloats((current) =>
      skillOnly && current.length && current[0].seatAmount !== null ? current : [next],
    );
  }, [value, receipt, baseline, reduced, levy, seat, skillIncome, trade]);
  // 拖动、应答或减动只把同一笔转成静态，不能重新计算它的截止时间。
  const receiptId = floats[0]?.id;
  useEffect(() => {
    if (receiptId === undefined) return;
    const timer = setTimeout(() => {
      setFloats((current) => (current[0]?.id === receiptId ? [] : current));
    }, CASH_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [receiptId]);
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
  fmt: (delta: number) => ReactNode;
  guohao: string;
}) {
  return (
    <>
      {floats.map((f) => (
        <span
          key={f.id}
          data-still={f.still || undefined}
          aria-hidden={!f.levy && !f.reward && !f.tradeLabel}
          role={f.levy || f.reward || f.tradeLabel ? "status" : undefined}
          aria-label={
            f.levy
              ? `${guohao}横征暴敛${f.delta > 0 ? "实收" : "实付"}${Math.abs(f.delta)}两`
              : f.tradeLabel
          }
          className={"game-cash-float " + cashChangeClass(f.delta)}
        >
          {f.reward && <SeatReward reward={f.reward} deducted={f.deducted} />}
          {fmt(f.delta)}
        </span>
      ))}
    </>
  );
}
