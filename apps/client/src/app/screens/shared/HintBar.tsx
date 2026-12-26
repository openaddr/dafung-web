// 各屏共用提示样式，提示的生命周期由 store 管理。
import { TESTIDS } from "@app/screens/game/testids";

interface HintBarProps {
  hint: string | null;
  level?: "error" | "info";
  /** overlay 在画面上方居中，inline 随内容排版。 */
  variant?: "overlay" | "inline";
  /** 浮层纵向定位使用完整的 Tailwind 类名，确保构建时可扫描。 */
  overlayTopClass?: string;
}

const OVERLAY_TOP_DEFAULT = "top-[calc(var(--safe-top)+12px)]";

export function HintBar({
  hint,
  level = "error",
  variant = "overlay",
  overlayTopClass = OVERLAY_TOP_DEFAULT,
}: HintBarProps) {
  if (!hint) return null;
  if (variant === "inline") {
    // 大厅卡内:错误红字、信息灰字(保留原 lobby 的轻量行样式)
    return (
      <div
        data-testid={TESTIDS.hint}
        className={
          "text-center font-wenkai text-xs " +
          (level === "error" ? "text-danger" : "text-paper-dim")
        }
      >
        {hint}
      </div>
    );
  }
  // 浮层式:居中顶部。error 升级为红底白字 chip——灰色小字在棋盘上有底图竞争,
  // 失败类提示玩家必须第一眼看到(评审 F4 改法)。
  return (
    <div
      data-testid={TESTIDS.hint}
      className={
        "pointer-events-none absolute left-1/2 -translate-x-1/2 rounded px-4 py-1 shadow " +
        overlayTopClass +
        " " +
        (level === "error"
          ? "bg-danger/95 text-white font-wenkai"
          : "bg-panel/95 text-paper font-wenkai")
      }
    >
      {hint}
    </div>
  );
}
