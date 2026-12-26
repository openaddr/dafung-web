// 组件收口:已收口——确认框走 ui/ 底件惯用法(细则 docs/design/组件收口.md)
// 离房、离局、认破产和跳过诊断保存共用。危险操作用朱砂描边，主按钮保留安全选项。
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@app/components/ui/dialog";
import { BannerButton } from "./BannerShell";
import { SCROLL_TESTIDS as T } from "./testids";

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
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
  }, []);

  return (
    <Dialog
      open
      modal
      // 点遮罩不关闭确认框。
      disablePointerDismissal
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        ref={popupRef}
        data-testid={T.confirmDialog}
        className="banner-card banner-shell w-max max-w-[min(400px,var(--safe-width))] px-7 py-5"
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
            <Button
              type="button"
              data-testid={T.confirmOk}
              onClick={onConfirm}
              className="rounded border border-danger/70 bg-transparent px-4 py-2 font-brush text-base text-danger transition-colors"
            >
              {confirmLabel}
            </Button>
            <BannerButton primary testid={T.confirmCancel} onClick={onCancel}>
              {cancelLabel}
            </BannerButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
