import { useMemo } from "react";

/** 沙盘与席位共用一次动作的时刻。重挂后从已经走过的进度接续。 */
export function useMotionBeat(beat: { at: number; duration: number } | undefined) {
  return useMemo(
    () => beat && { duration: beat.duration, delay: beat.at - performance.now() },
    [beat],
  );
}
