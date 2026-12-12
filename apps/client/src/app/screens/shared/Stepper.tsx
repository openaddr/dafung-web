// 组件收口:保留现实现(语义达标,动到时才评估收口)(细则 docs/design/组件收口.md)
// 步进器(X10 #29):小范围数值调节(玩家数 2-8),替代原生 select——
// − / + 夹数字;两钮各 40×40(触达达标),到界禁用;
// 按钮使用原生交互语义。
// data-testid 契约:数值 = testid,按钮 = `${testid}-minus` / `${testid}-plus`。
export function Stepper({
  testid,
  ariaLabel,
  value,
  min,
  max,
  onChange,
}: {
  testid: string;
  /** 可及名词根:−/+ 的 aria-label = 「减少/增加」+ 它(如「减少玩家数」)。 */
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const btn =
    "flex size-(--touch-target) shrink-0 items-center justify-center rounded border border-paper/25 bg-bg/60 font-brush text-lg leading-none text-paper transition-colors disabled:opacity-40";
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        data-testid={`${testid}-minus`}
        aria-label={`减少${ariaLabel}`}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
        className={btn}
      >
        −
      </button>
      <span
        key={value}
        data-testid={testid}
        className="setup-readout min-w-10 text-center font-deco text-base text-paper tabular-nums"
      >
        {value}
      </span>
      <button
        type="button"
        data-testid={`${testid}-plus`}
        aria-label={`增加${ariaLabel}`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
        className={btn}
      >
        +
      </button>
    </div>
  );
}
