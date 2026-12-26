// 组件收口:已收口——确认框走 ui/ 底件惯用法(细则 docs/design/组件收口.md)
// 离房、离局、认破产等操作共用。标题、正文关联与模态行为由 ui/dialog 提供。
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@app/components/ui/dialog";
import { BannerButton } from "./BannerShell";
import { SCROLL_TESTIDS as T } from "./testids";

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** 默认使用遮罩拦截弹层外的点击。 */
  backdropBlocks?: boolean;
  /** 可为这次确认单独指定容器和按钮的定位前缀。 */
  testid?: string;
  /** 危险确认变体(#836,DESIGN §4.2「朱=权险」):confirm 钮转破产卷轴「认破产」
   *  同款朱砂描边警示钮,主行动墨钮让位给 cancel 侧(「继续对局」这类安全动作)——
   *  不可逆动作不再吃 primary。文案/testid/DOM 序零变化,纯视觉权重。 */
  danger?: boolean;
}

export function ConfirmDialog({
  title,
  children,
  confirmLabel = "确认",
  cancelLabel = "取消",
  onConfirm,
  onCancel,
  backdropBlocks = true,
  testid,
  danger,
}: ConfirmDialogProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  // 调用方可能直接卸载确认框。焦点落到 body 时才还给打开前的元素。
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    return () => {
      if (document.activeElement === document.body && previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  // 全模态下，点遮罩可能让焦点落到 body。焦点离开或在外部按 Tab 时将它拉回。
  // Portal 延迟挂载，监听挂在 document 上，事件触发时再通过 ref 取弹层。
  useEffect(() => {
    if (!backdropBlocks) return;
    const focusFirst = () =>
      popupRef.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
    const onFocusOut = (e: FocusEvent) => {
      const popup = popupRef.current;
      if (!popup || popup.inert || !(e.target instanceof Node) || !popup.contains(e.target)) return;
      const next = e.relatedTarget;
      if (next instanceof Node && popup.contains(next)) return;
      requestAnimationFrame(() => {
        const p = popupRef.current;
        // 弹层已卸载(确认/取消关框)则让位给关闭还焦兜底
        if (p?.isConnected && !p.inert && !p.contains(document.activeElement)) focusFirst();
      });
    };
    const onTab = (e: KeyboardEvent) => {
      const popup = popupRef.current;
      if (e.key !== "Tab" || !popup || popup.inert || popup.contains(document.activeElement))
        return;
      e.preventDefault();
      focusFirst();
    };
    document.addEventListener("focusout", onFocusOut);
    window.addEventListener("keydown", onTab);
    return () => {
      document.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("keydown", onTab);
    };
  }, [backdropBlocks]);

  return (
    <Dialog
      open
      // trap-focus 保持焦点边界，允许外部指针操作。
      modal={backdropBlocks ? true : "trap-focus"}
      // 点遮罩不关闭确认框。
      disablePointerDismissal
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        ref={popupRef}
        data-testid={testid ?? T.confirmDialog}
        overlayProps={{
          // 非模态遮罩放行棋盘点击。
          style: backdropBlocks ? undefined : { pointerEvents: "none" },
        }}
        className={
          "banner-card banner-shell w-max max-w-[min(400px,var(--safe-width))] px-7 py-5" +
          (backdropBlocks ? "" : " pointer-events-auto")
        }
      >
        <DialogTitle data-testid={T.scrollTitle} className="mb-2 shrink-0 text-center text-xl">
          {title}
        </DialogTitle>
        <div className="flex min-h-0 flex-col">
          {/* 动态正文用文楷，DialogDescription 将说明关联到弹窗。 */}
          <DialogDescription className="mb-3.5 min-h-0 overflow-y-auto overscroll-contain font-wenkai text-[17px] wrap-anywhere text-paper">
            {children}
          </DialogDescription>
          <div className="flex shrink-0 flex-wrap justify-center gap-3">
            {/* 危险操作强调取消按钮，保持按钮顺序和定位前缀。 */}
            {danger ? (
              <>
                <Button
                  type="button"
                  data-testid={testid ? `${testid}-ok` : T.confirmOk}
                  onClick={onConfirm}
                  className=" rounded border border-danger/70 bg-transparent px-4 py-2 font-brush text-base text-danger transition-colors "
                >
                  {confirmLabel}
                </Button>
                <BannerButton
                  primary
                  testid={testid ? `${testid}-cancel` : T.confirmCancel}
                  onClick={onCancel}
                >
                  {cancelLabel}
                </BannerButton>
              </>
            ) : (
              <>
                <BannerButton
                  primary
                  testid={testid ? `${testid}-ok` : T.confirmOk}
                  onClick={onConfirm}
                >
                  {confirmLabel}
                </BannerButton>
                <BannerButton
                  testid={testid ? `${testid}-cancel` : T.confirmCancel}
                  onClick={onCancel}
                >
                  {cancelLabel}
                </BannerButton>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
