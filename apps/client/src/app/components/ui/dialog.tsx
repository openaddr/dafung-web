// 组件收口:已收口底件——shadcn CLI 管理,已改水墨皮;CLI 更新时 diff 保留皮差异(细则 docs/design/组件收口.md)
// shadcn/ui Dialog(base-vega 风格)的水墨适配底件:Base UI 行为 + 本项目 token 皮。
// 由 components.json + `bunx shadcn add dialog` 的拷贝管线维护(已按水墨主题改皮,
// 后续 CLI 更新组件时 diff 这里的改皮差异)。部件映射:Overlay→Backdrop、
// Content→Popup,导出名与 data-slot 沿用 shadcn 惯例不变。
// 简单确认框/纯表单弹层直接用本文件;器物级自定义皮肤(如游戏横幅 BannerShell)
// 直接用 @base-ui/react 的 Dialog 原语自行组皮,行为口径(焦点陷阱/aria-modal/
// Esc/点外关闭)与本底件保持一致。
// 题名拖动(#674):底件系弹窗出厂即带——本体外挂 --drag-x/--drag-y 变量消费位,
// 拖拽逻辑单源在 hooks/use-dialog-drag;shell 经 <DialogDragHandle> 组件把手摊在
// 题名行上(PileShell/ConfirmDialog/MapSelectPanel/JinnangDetailSheet 宽裕屏形态),
// 业务弹窗(children)零改动。遮罩随拖离中心减淡,色值单源在 hook 文件。
import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "@app/utils/cn";
import {
  DialogDragProvider,
  OVERLAY_TINT,
  OVERLAY_TINT_DIMMED,
  OVERLAY_TINT_STACKED,
  useDialogDrag,
} from "@app/hooks/use-dialog-drag";
import { useDialogPeekSurface, useDialogStackSlot } from "@app/hooks/dialog-stack";
import { TESTIDS } from "@app/screens/game/testids";
import { DialogControlsActive, DialogMinimize } from "./dialog-controls";

const DialogMinimizeContext = React.createContext<
  (ReturnType<typeof useDialogPeekSurface> & { active: boolean; closeFromBack: () => void }) | null
>(null);
const DialogAccessoryContext = React.createContext<React.RefCallback<HTMLElement> | null>(null);

export function useDialogMinimize() {
  return React.useContext(DialogMinimizeContext);
}

function Dialog<Payload>(props: DialogPrimitive.Root.Props<Payload>) {
  const active = props.open === true;
  const peek = useDialogPeekSurface(active);
  const ownActions = React.useRef<DialogPrimitive.Root.Actions>(null);
  const actions = props.actionsRef ?? ownActions;
  const closeFromBack = React.useCallback(() => actions.current!.close(), [actions]);
  React.useLayoutEffect(() => {
    // 退出 Base UI 的模态与退场生命周期，Portal keepMounted 保留原内容树。
    if (peek.hidden) actions.current!.unmount();
  }, [actions, peek.hidden]);

  return (
    <DialogMinimizeContext.Provider value={{ ...peek, active, closeFromBack }}>
      <DialogPrimitive.Root
        {...props}
        open={peek.hidden ? false : props.open}
        actionsRef={actions}
        disablePointerDismissal={
          peek.minimize !== undefined && props.modal !== "trap-focus"
            ? false
            : props.disablePointerDismissal
        }
        onOpenChange={(open, details) => {
          if (!open && details.reason === "outside-press" && peek.minimize !== undefined) {
            details.cancel();
            peek.minimize();
            return;
          }
          props.onOpenChange?.(open, details);
        }}
      />
    </DialogMinimizeContext.Provider>
  );
}
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

function DialogOverlay({
  className,
  dimmed,
  stacked,
  style,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Backdrop> & {
  /** 拖离中心减淡态(#674;useDialogDrag 的 dimmed,色值单源在 hook 文件)。 */
  dimmed?: boolean;
  /** 叠层减淡态(#767;开栈栈深>1 且本层为上层,计数单源 hooks/dialog-stack)。 */
  stacked?: boolean;
}) {
  return (
    <DialogPrimitive.Backdrop
      forceRender
      data-slot="dialog-overlay"
      className={cn("fixed inset-0 z-50", className)}
      style={{
        // 两档减淡取强不叠加:拖离(0.15)强于叠层(0.28)
        backgroundColor: dimmed
          ? OVERLAY_TINT_DIMMED
          : stacked
            ? OVERLAY_TINT_STACKED
            : OVERLAY_TINT,
        ...style,
      }}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  overlayProps,
  ref: contentRef,
  initialFocus,
  finalFocus,
  render,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.Popup>, "style"> & {
  style?: React.CSSProperties;
  /** 透传给内部遮罩(DialogOverlay)。非模态弹层(modal="trap-focus")需要遮罩
   *  pointer-events 放行底层交互——必须走内联 style:banner.css 等未分层规则里的
   *  pointer-events:auto 恒压过 utilities 层的 pointer-events-none 类。 */
  overlayProps?: React.ComponentProps<typeof DialogPrimitive.Backdrop>;
}) {
  const peek = useDialogMinimize();
  const hidden = peek?.hidden === true;
  const minimize = peek?.minimize;
  const showMinimize = minimize !== undefined && peek?.inspection === false;
  // 题名拖动(#674):拖拽原语住本件,弹窗本体即变量宿主;消费方 ref(如
  // ConfirmDialog 的 popupRef)与本件内部 ref 组合,不覆盖。
  const popupRef = React.useRef<HTMLDivElement | null>(null);
  const drag = useDialogDrag({ popupRef });
  // 叠层开栈(#767):本件挂载即活弹层入栈(Portal 随 open 挂载,卸载=关闭出栈),
  // 栈深>1 且本层为上层 → 遮罩消费减淡档 --mask-dim-stacked。
  const { stacked, frontmost, attachAccessory } = useDialogStackSlot(
    peek?.active === true && !hidden,
    true,
    peek?.closeFromBack,
    peek?.inGame === true,
  );
  const setPanel = (node: HTMLDivElement | null) => {
    popupRef.current = node;
    if (peek !== null) peek.element.current = node;
    if (typeof contentRef === "function") contentRef(node);
    else if (contentRef != null) contentRef.current = node;
  };
  const panel = {
    "data-slot": "dialog-content",
    "data-peek-available": showMinimize || undefined,
    className: cn(
      "paper-skin fixed top-(--safe-center-y) left-(--safe-center-x) z-50 flex max-h-[min(86dvh,var(--safe-height))] max-w-(--safe-width) translate-x-[calc(-50%_+_var(--drag-x,0px))] translate-y-[calc(-50%_+_var(--drag-y,0px))] flex-col rounded-[3px] border border-gold/30 bg-gradient-to-b from-paper-hi to-paper-lo px-6 py-5 text-paper shadow-[var(--ink-shadow-sm)]",
      className,
    ),
    ...props,
    ref: setPanel,
    inert: hidden || !frontmost || props.inert,
  };
  const body = (
    <DialogDragProvider value={drag} enabled={peek?.inGame !== true}>
      <DialogControlsActive.Provider value={!panel.inert}>
        <DialogAccessoryContext.Provider
          value={peek?.accessory && !hidden && frontmost ? attachAccessory : null}
        >
          {children}
        </DialogAccessoryContext.Provider>
        {showMinimize && <DialogMinimize onClick={minimize} />}
      </DialogControlsActive.Provider>
    </DialogDragProvider>
  );
  const focus = { initialFocus, finalFocus: hidden ? (false as const) : finalFocus, render };
  return (
    <DialogPrimitive.Portal keepMounted={hidden || minimize !== undefined} hidden={hidden}>
      <DialogOverlay
        {...overlayProps}
        data-testid={minimize !== undefined ? TESTIDS.modalBackdrop : undefined}
        dimmed={drag.dimmed}
        stacked={stacked}
      />
      {peek?.inGame ? (
        <DialogPrimitive.Popup
          className="game-dialog-focus"
          aria-label={props["aria-label"]}
          inert={panel.inert}
          {...focus}
        >
          <div {...panel}>{body}</div>
        </DialogPrimitive.Popup>
      ) : (
        <DialogPrimitive.Popup {...panel} {...focus}>
          {body}
        </DialogPrimitive.Popup>
      )}
    </DialogPrimitive.Portal>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  const attachAccessory = React.useContext(DialogAccessoryContext);
  const inGame = useDialogMinimize()?.inGame;
  const title = (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      tabIndex={inGame ? -1 : undefined}
      className={cn("m-0 font-title text-[22px] tracking-[3px] text-paper", className)}
      {...props}
    />
  );
  if (!inGame) return title;
  // 入口随响应窗进出，读屏所在的题名始终保留原节点。
  return (
    <div className={attachAccessory === null ? "contents" : "game-dialog-title-row"}>
      {title}
      {attachAccessory !== null && <span ref={attachAccessory} className="game-dialog-accessory" />}
    </div>
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-paper-dim", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogDescription,
};
