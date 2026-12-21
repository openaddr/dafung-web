import type { BrowserContextOptions } from "playwright-core";

export const MOBILE_VIEWPORTS = {
  standard: { width: 844, height: 390 },
  compact: { width: 667, height: 375 },
  wide: { width: 932, height: 430 },
  portraitPrompt: { width: 390, height: 844 },
} as const;

/** 用户明确要求的单次截图/排查工具默认环境(DESIGN §4.7)。 */
export const MOBILE_CONTEXT_OPTIONS = {
  viewport: MOBILE_VIEWPORTS.standard,
  isMobile: true,
  hasTouch: true,
} satisfies BrowserContextOptions;

export function requireMobileViewport(viewport: BrowserContextOptions["viewport"]): void {
  const sizes = Object.values(MOBILE_VIEWPORTS);
  if (
    viewport &&
    sizes.some(({ width, height }) => width === viewport.width && height === viewport.height)
  ) {
    return;
  }
  const allowed = sizes.map(({ width, height }) => `${width}×${height}`).join("、");
  throw new RangeError(`截图需使用安卓视口（${allowed}）`);
}
