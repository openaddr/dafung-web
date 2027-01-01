import type { TileVisualState } from "@app/components/board/city-scene";

/** 与棋边磨枪同向的枪尖与朱缨。席位、预览和实扣用同一轮廓。 */
export function SpearTip({ size = "1.1em" }: { size?: string | number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 20 20">
      <path d="M1 17 11 7 13 9 3 19ZM8 8l2-4 9-3-3 9-4 2z" fill="currentColor" />
      <path d="m10 9 7-6-4 6z" fill="var(--color-panel)" />
      <path d="M9 10Q3 12 1 7Q3 9 8 6L10 8Z" fill="var(--color-danger)" />
    </svg>
  );
}

/** 实扣和归属交接共用这次实际生效的加伤。 */
export function StrikeSpear({ state: { sharpen } }: { state: TileVisualState }) {
  if (!sharpen || sharpen.applied === 0) return null;
  return (
    <span className="inline-flex items-center text-gold-bright" aria-hidden>
      <SpearTip />+{sharpen.applied}
    </span>
  );
}
