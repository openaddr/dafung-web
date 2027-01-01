/** 经过城池沿用城数图形，出城箭头把途经收入与轮末守城收益分开。 */
export function CityIcon({ passing }: { passing?: boolean }) {
  return (
    <svg
      aria-hidden
      width={passing ? 17 : 14}
      height={12}
      viewBox={passing ? "0 0 23 16" : "0 0 16 16"}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    >
      <path d="M1 14h14M2 14V6h3v2h1V3h4v5h1V6h3v8M6 14v-3a2 2 0 0 1 4 0v3" />
      {passing && <path d="m17 3 5 5-5 5" strokeWidth="2" />}
    </svg>
  );
}
