// BannerShell 和 VictoryScreen 共用的焦点管理原语。豁免范围见 docs/design/组件收口.md。
// 1. 挂载不夺焦:恒不自动聚焦容器内首件——首焦点若落在 × 关闭钮会促成 Enter 误关;
//    焦点已在容器内(输入框 autoFocus)或在外(触发钮持有)都不打扰。
// 2. Tab 不出容器:document 级 keydown 圈定——容器内 Tab/Shift+Tab 到边缘 preventDefault
//    回绕;焦点在外(含点遮罩掉焦到 body)时 Tab 重新进容器。focusin 漂出即拉回最近容器内
//    焦点位。
// 3. 关闭还焦:卸载时把焦点还给挂载前的元素(元素已离 DOM 则放弃,不猜转移目标)。
import {
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type Ref,
} from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/** 可聚焦且实际渲染(inert/display:none 排除;含离屏但非隐藏的元素)。 */
function focusableIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.closest("[inert]") && el.getClientRects().length > 0,
  );
}

interface DialogFocusScopeProps {
  /** 把陷阱行为合并到子元素上(BannerShell/VictoryScreen 均以此挂壳,不引入额外 DOM 节点;
   *  子元素自带 ref 时与其组合,不覆盖)。 */
  asChild?: boolean;
  /** 当前是否拥有焦点；临时让出时保留内容树和滚动。 */
  active?: boolean;
  /** 被上层覆盖或收为看局面时，焦点由当前界面管理。 */
  restoreOnClose?: boolean;
  children: ReactNode;
}

export function DialogFocusScope({
  asChild,
  active = true,
  restoreOnClose = true,
  children,
}: DialogFocusScopeProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  // 挂载前持有焦点的元素(卸载还焦目标);lastInner = 最近一次容器内焦点位(拉回锚点)。
  const prevFocusRef = useRef<HTMLElement | null | undefined>(undefined);
  const lastInnerRef = useRef<HTMLElement | null>(null);
  const restoreOnCloseRef = useRef(restoreOnClose);
  useLayoutEffect(() => {
    restoreOnCloseRef.current = restoreOnClose;
  }, [restoreOnClose]);

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    const currentFocus = document.activeElement;
    if (prevFocusRef.current === undefined) {
      prevFocusRef.current = currentFocus instanceof HTMLElement ? currentFocus : null;
    }
    if (currentFocus instanceof HTMLElement && container.contains(currentFocus)) {
      lastInnerRef.current = currentFocus;
    }
    let focusOutTimer: ReturnType<typeof setTimeout> | undefined;

    // Tab 圈定:容器内到边缘回绕;焦点在外时重新进容器(方向跟随 Shift)。
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const scope = containerRef.current;
      if (!scope) return;
      const focusables = focusableIn(scope);
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && scope.contains(active);
      if (!inside) {
        // 挂载不夺焦口径下的首次 Tab:从边缘进入,方向与按键一致。
        if (focusables.length) {
          e.preventDefault();
          (e.shiftKey ? focusables[focusables.length - 1] : focusables[0]).focus();
        }
        return;
      }
      if (!focusables.length) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    // 焦点漂出即拉回:点遮罩 mousedown 掉焦到 body、程序性 focus 到外部等。
    const onFocusIn = (e: FocusEvent) => {
      const scope = containerRef.current;
      if (!scope) return;
      const target = e.target as Node;
      if (scope.contains(target)) {
        lastInnerRef.current = target as HTMLElement;
        return;
      }
      const anchor =
        lastInnerRef.current && scope.contains(lastInnerRef.current)
          ? lastInnerRef.current
          : focusableIn(scope)[0];
      anchor?.focus();
    };

    // 掉焦补拍:blur()/非焦点元素点击在 Chromium 不派发 body 的 focusin,容器 focusout
    // (relatedTarget 出容器或为 null)延迟一帧复查,焦点仍在外才拉回。
    const onFocusOut = (e: FocusEvent) => {
      const scope = containerRef.current;
      if (!scope) return;
      const next = e.relatedTarget as Node | null;
      if (next && scope.contains(next)) return;
      const anchor =
        lastInnerRef.current && scope.contains(lastInnerRef.current)
          ? lastInnerRef.current
          : focusableIn(scope)[0];
      clearTimeout(focusOutTimer);
      focusOutTimer = setTimeout(() => {
        const live = containerRef.current;
        if (!live) return;
        const active = document.activeElement;
        if (!active || (active !== document.body && !live.contains(active))) return;
        anchor?.focus();
      }, 0);
    };

    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("focusin", onFocusIn, true);
    container.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("keydown", onKeydown, true);
      document.removeEventListener("focusin", onFocusIn, true);
      container.removeEventListener("focusout", onFocusOut);
      clearTimeout(focusOutTimer);
    };
  }, [active]);
  useEffect(
    () => () => {
      const prev = prevFocusRef.current;
      if (restoreOnCloseRef.current && prev?.isConnected && !prev.closest("[hidden], [inert]")) {
        prev.focus();
      }
    },
    [],
  );

  if (!asChild || !isValidElement(children)) {
    return (
      <div ref={containerRef as Ref<HTMLDivElement>} style={{ display: "contents" }}>
        {children}
      </div>
    );
  }
  const child = children as React.ReactElement<{ ref?: Ref<HTMLElement> }>;
  return cloneElement(child, {
    ref: (node: HTMLElement | null) => {
      containerRef.current = node;
      const childRef = child.props.ref;
      if (typeof childRef === "function") childRef(node);
      else if (childRef && typeof childRef === "object") childRef.current = node;
    },
  });
}
