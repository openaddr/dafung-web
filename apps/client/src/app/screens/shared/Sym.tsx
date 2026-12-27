// 界面符号统一在 SymName 与 PATHS 登记。离线中文字体缺少部分符号，
// 用内联 SVG 保持字形稳定，颜色随 currentColor 变化。
import type { ReactNode } from "react";

type SymName =
  | "back"
  | "sound"
  | "play"
  | "stop"
  | "close"
  | "minus"
  | "expand"
  | "nextGroup"
  | "watch"
  | "target"
  | "flame"
  | "overview"
  | "settings";

const PATHS: Record<SymName, ReactNode> = {
  // 返回 ←:所有「返回/回退」按钮统一用此,勿混近义形
  back: <path d="M11 4 L5 8 L11 12 M5 8 H15" fill="none" />,
  // 音符 ♪:首页音效试听入口。
  sound: (
    <>
      <path d="M8 12.5 V3.5 L15 2 V11" fill="none" />
      <ellipse cx="6" cy="12.6" rx="2.2" ry="1.7" />
      <ellipse cx="13" cy="11.1" rx="2.2" ry="1.7" />
    </>
  ),
  // 音效试听的播放和停止。
  play: <path d="M6 2.5 L17 8 L6 13.5 Z" />,
  stop: <rect x="6.5" y="3.5" width="9" height="9" rx="1" />,
  // 关闭可退出的弹窗。
  close: <path d="M4 4 L16 14 M16 4 L4 14" fill="none" />,
  // 最小化 −:隐藏对局弹层，保留当前步骤。
  minus: <path d="M5 8 H17" fill="none" />,
  // 展开/下拉 ▾:行尾「还有下级可选」提示(地图行尾/设置分组)
  expand: <path d="M4 6 L10 11.5 L16 6" fill="none" />,
  nextGroup: <path d="M4 2.5L11 7.5L18 2.5M4 8.5L11 13.5L18 8.5" strokeWidth={2.2} fill="none" />,
  watch: (
    <g fill="none">
      <path d="M1 8Q11 -5 21 8Q11 21 1 8Z" />
      <circle cx="11" cy="8" r="3" />
    </g>
  ),
  target: (
    <g fill="none" strokeWidth="1.35">
      <circle cx="11" cy="8" r="5.4" />
      <circle cx="11" cy="8" r="1.1" fill="currentColor" />
      <path d="M11 .7v3.2 M11 12.1v3.2 M3.7 8h3.2 M15.1 8h3.2" />
    </g>
  ),
  flame: (
    <path
      stroke="none"
      d="M10 0c5 2 2 6 5 7l1-3c4 6 1 12-5 12S2 11 6 5q0 3 2 3c2-2 3-5 2-8Zm1 8c0 2-2 3-2 5a2 2 0 1 0 4 0c0-2-1-3-2-5Z"
      fillRule="evenodd"
    />
  ),
  // 三横菜单，打开对局设置。
  overview: (
    <>
      <path d="M4.5 4.5 H17.5" fill="none" />
      <path d="M4.5 8 H17.5" fill="none" />
      <path d="M4.5 11.5 H17.5" fill="none" />
    </>
  ),
  // 设置齿轮。
  settings: (
    <>
      <circle cx="11" cy="8" r="2.6" fill="none" />
      <path
        d="M11 2.4 V4.4 M11 11.6 V13.6 M5.4 8 H7.4 M14.6 8 H16.6 M7 4 L8.4 5.4 M13.6 10.6 L15 12 M15 4 L13.6 5.4 M8.4 10.6 L7 12"
        fill="none"
      />
    </>
  ),
};

export function Sym({
  name,
  size = 14,
  className,
}: {
  name: SymName;
  /** 渲染高度（px），宽度按 22×16 的 viewBox 等比缩放。 */
  size?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 22 16"
      width={size * (22 / 16)}
      height={size}
      className={className}
      style={{ verticalAlign: "-0.125em" }}
    >
      <g
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="currentColor"
      >
        {PATHS[name]}
      </g>
    </svg>
  );
}
