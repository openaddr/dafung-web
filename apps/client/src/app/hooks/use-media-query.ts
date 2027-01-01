// 媒体查询 hook(M-1 窄屏布局基础设施):matchMedia + change 监听,
// 视口跨越断点时驱动重渲染(本项目纯 CSR,无 SSR 顾虑)。
import { useEffect, useState, useSyncExternalStore } from "react";

/** 任意媒体查询是否命中;query 变更时重挂监听,卸载时移除(cleanup 齐全)。 */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** 窄屏(X6 #25):覆盖式抽屉按可用空间判断，宽不超过 767px 或高不超过 500px。
 *  横屏手机即使宽度超过 767px，高度仍可能需要抽屉；输入设备不改变布局。
 *  500px 与矮横屏档 SHORT_LANDSCAPE_QUERY 同值，两者语义分别为抽屉与形态分档。 */
const IS_NARROW_QUERY = "(max-width: 767px), (max-height: 500px)";

/** 窄屏:见 IS_NARROW_QUERY。 */
export const useIsNarrow = () => useMediaQuery(IS_NARROW_QUERY);

/** 矮横屏档(#751/S1 形态分档,ADR-0018/#703):全浮层紧凑档断点,844×390 一类
 *  矮横屏视口。JS 结构分支两家共用本常量(HomeScreen/LobbyScreen);
 *  CSS 侧同串 media 开口在各屏 css(开口头注指认本单源)——
 *  改断点先改这里,JS/CSS 各档随之。 */
const SHORT_LANDSCAPE_QUERY = "(orientation: landscape) and (max-height: 500px)";

/** 矮横屏档:见 SHORT_LANDSCAPE_QUERY。 */
export const useIsShortLandscape = () => useMediaQuery(SHORT_LANDSCAPE_QUERY);

declare global {
  interface Window {
    readonly DafungMotion: { current(media: boolean): string };
  }
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
type MotionPreference = EventTarget & { readonly matches: boolean };
let preference: MotionPreference | null = null;
export interface MotionReading {
  host: "android" | "harmony" | "web";
  animator: number | null;
  media: boolean;
  reduced: boolean;
}
let reading: MotionReading | null = null;

export function readMotion(): MotionReading {
  if (reading !== null) return reading;
  const media = prefersReducedMotion();
  return { host: "web", animator: null, media, reduced: media };
}

/** 数值从 1 倍改成 0.5 倍不切换减动，只有打开的诊断面板需要刷新。 */
function subscribeReading(notify: () => void) {
  const source = motionPreference()!;
  source.addEventListener("reading", notify);
  return () => source.removeEventListener("reading", notify);
}

export function useMotionReading() {
  const live = useSyncExternalStore(subscribeReading, () => reading);
  return live === null ? readMotion() : live;
}

export function describeMotion({ host, animator, media, reduced }: MotionReading) {
  const source = {
    web: "网页",
    harmony: "鸿蒙",
    android: animator === null ? "安卓未设置（默认 1 倍）" : `安卓 ${animator} 倍`,
  }[host];
  return `${source} · WebView 减动${media ? "开" : "关"} · 游戏${reduced ? "减动" : "正常播放"}`;
}

/** 整个页面共用同一份读数，换局、重连和重挂组件都不重置。 */
export function installMotionPreference(source: Window["DafungMotion"] | "harmony" | "web") {
  const android = typeof source === "string" ? null : source;
  const media = window.matchMedia(REDUCED_MOTION);
  const motion = Object.assign(new EventTarget(), { matches: false });
  const sync = () => {
    // WebView 可能从冷启起一直报告相同值。安卓每次都以原生读数为准。
    const raw = android === null ? "unset" : android.current(media.matches);
    const animator = raw === "unset" ? null : Number(raw);
    if (raw !== "unset" && (!raw.trim() || !Number.isFinite(animator)))
      throw new Error("无法读取安卓动画倍率");
    const reduced = android === null ? media.matches : animator === 0;
    reading = {
      host: typeof source === "string" ? source : "android",
      animator,
      media: media.matches,
      reduced,
    };
    document.documentElement.toggleAttribute("data-reduced-motion", reduced);
    motion.dispatchEvent(new Event("reading"));
    if (motion.matches === reduced) return;
    motion.matches = reduced;
    motion.dispatchEvent(new Event("change"));
  };
  // WebView 的可见事件可能先于 Activity 的恢复通知。先于对局监听安装，首个新动作即生效。
  const resume = () => {
    if (!document.hidden) sync();
  };
  media.addEventListener("change", sync);
  if (android !== null) window.addEventListener("dafung-motion", sync);
  document.addEventListener("visibilitychange", resume);
  preference = motion;
  sync();
  return () => {
    media.removeEventListener("change", sync);
    if (android !== null) window.removeEventListener("dafung-motion", sync);
    document.removeEventListener("visibilitychange", resume);
    document.documentElement.removeAttribute("data-reduced-motion");
    preference = null;
    reading = null;
  };
}

/** 无界面的表现测试没有媒体查询，独立挂载组件时直接读宿主媒体查询。 */
export const motionPreference = () =>
  typeof window === "undefined" ? null : (preference ?? window.matchMedia(REDUCED_MOTION));
export const prefersReducedMotion = () => motionPreference()?.matches === true;

function subscribeMotion(notify: () => void) {
  const motion = motionPreference()!;
  motion.addEventListener("change", notify);
  return () => motion.removeEventListener("change", notify);
}

export const usePrefersReducedMotion = () =>
  useSyncExternalStore(subscribeMotion, prefersReducedMotion);
