// 组件收口:换技和破产清算共用 DialogFocusScope、ScrollArea 和 Base UI 按钮。
// 题行与操作区固定，正文独立滚动。见 docs/design/组件收口.md。
import type { ReactNode } from "react";
import type { useButtonTouch } from "@app/hooks/use-button-touch";
import { DialogFocusScope } from "@app/screens/shared/DialogFocusScope";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { Button } from "@base-ui/react/button";
import { OVERLAY_TINT, OVERLAY_TINT_STACKED } from "@app/hooks/use-dialog-drag";
// 叠层开栈(#767):同帧多弹层时上层遮罩减淡,计数器单源在 hook 文件
import { useDialogPeekSurface, useDialogStackSlot } from "@app/hooks/dialog-stack";
import { DialogControlIcon, DialogMinimize } from "@app/components/ui/dialog-controls";
import { SCROLL_TESTIDS as T } from "./testids";
import { TESTIDS } from "../testids";

interface BannerShellProps {
  title: string;
  children: ReactNode;
  /** 固定操作区，不随正文滚动。未提供时不占空间。 */
  footer?: ReactNode;
  /** 决策所需的读数，固定在滚动井上方。 */
  summary?: ReactNode;
  /** 与题名同列的读数和分类入口。 */
  headingAside?: ReactNode;
  /** 可放弃的弹层提供关闭钮。 */
  onClose?: () => void;
  /** 有可撤销的步骤时，先退一步，保留卷轴。 */
  onBack?: () => void;
  /** 外层容器的 data-testid。 */
  testid?: string;
  /** 全高抉择固定居中，系统返回时最小化。 */
  fullHeight?: boolean;
  /** 分页内容换页时重置正文的滚动位置。 */
  bodyKey?: string;
  className?: string;
}

/** 决策弹层共用按钮(旧 .btn .btn-primary → ink-btn/note-btn 种,app.css 材质单源)。
 *  为什么放这:所有决策弹层共用一套按钮观感。 */
export function BannerButton({
  children,
  onClick,
  touch,
  primary,
  testid,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  touch?: ReturnType<typeof useButtonTouch>;
  primary?: boolean;
  testid?: string;
  disabled?: boolean;
}) {
  return (
    <Button
      {...touch}
      type="button"
      data-testid={testid}
      onClick={onClick}
      disabled={disabled}
      className={
        primary
          ? "ink-btn relative rounded-[5px] px-5 py-2.5 font-brush text-[17px] transition-colors disabled:opacity-40"
          : "note-btn relative rounded-[5px] px-4 py-2 font-brush text-[15px] transition-colors disabled:opacity-40"
      }
    >
      {children}
    </Button>
  );
}

export function BannerShell({
  title,
  children,
  footer,
  summary,
  headingAside,
  onClose,
  onBack,
  testid,
  fullHeight,
  bodyKey,
  className,
}: BannerShellProps) {
  // 叠层开栈(#767):栈深>1 且本层为上层时
  // 遮罩消费减淡档 --mask-dim-stacked(alpha 单源 app.css,rgb 三元组与两档同族)。
  const peek = useDialogPeekSurface(true);
  const { stacked, frontmost, attachAccessory } = useDialogStackSlot(
    !peek.hidden,
    false,
    onBack ?? onClose ?? peek.minimize,
    peek.inGame,
  );

  const shellBody = (
    <div
      ref={(node) => {
        peek.element.current = node;
      }}
      data-testid={testid ?? T.scrollShell}
      className={`banner-card banner-shell relative flex flex-col ${
        fullHeight ? "h-full w-full" : "max-h-[86dvh] w-[clamp(480px,72vw,640px)] px-6 py-4"
      } ${className ?? ""}`}
    >
      <div
        data-banner-heading={peek.minimize !== undefined || onClose !== undefined || undefined}
        data-peek-close={peek.minimize !== undefined && onClose !== undefined ? true : undefined}
        className="banner-heading relative mb-1 flex shrink-0 items-center justify-center gap-2.5 border-b border-[rgba(217,185,92,0.35)] px-1 pb-2 pt-0.5"
      >
        {/* 题印的 rgba(43,35,23,0.5) 属墨影，作为阴影保留字面量。 */}
        <span
          aria-hidden="true"
          className="flex h-[24px] w-[24px] flex-none rotate-[-4deg] items-center justify-center rounded-[3px] bg-gradient-to-b from-gold-bright to-gold-deep font-title text-[15px] leading-none text-lacquer shadow-[0_1px_3px_rgba(43,35,23,0.5)]"
        >
          {/* 题印取题名首个汉字:详情题名带「」引号,直取首字会把括号钤进印里 */}
          {title.match(/\p{Script=Han}/u)?.[0] ?? title.slice(0, 1)}
        </span>
        <h2
          data-testid={T.scrollTitle}
          className="m-0 font-title text-[26px] tracking-[4px] text-gold-bright"
        >
          {title}
        </h2>
        {headingAside}
        {peek.accessory && !peek.hidden && (
          <span ref={attachAccessory} className="game-dialog-accessory" />
        )}
        {onClose && (
          <Button
            type="button"
            data-testid={T.scrollClose}
            aria-label="关闭"
            onClick={onClose}
            className="dialog-control"
          >
            <DialogControlIcon name="close" />
          </Button>
        )}
        {peek.minimize !== undefined && <DialogMinimize onClick={peek.minimize} />}
      </div>
      {/* 正文井:深墨实底(bg-deep)收口深底可读性——纸色正文 ≈16:1、淡纸 ≈9:1、
          朱砂警示 ≈5.5:1,全部 ≥4.5(漆金带上直接排小字对 danger 仅 ≈4.1,井底加深
          是对比度核查的收口手段,#509 残留 2 在此了结)。#846:井本体 = ui/scroll-area
          根(PileShell 同款底件,keepMounted 轨道首帧可见滚动提示),min-h-0 保住
          限高内滚链(壳体 max-h 86dvh → 井 min-h-0 → viewport flex-1 内滚),
          长内容(破产清单等)横屏也不溢出;内衬 px-3/py-3 随内容走(挂井内包裹层,
          视口缘的渐隐带才贴得住内容断头处,观感口径同 pile-body 内容 margin)。 */}
      {summary != null && <div className="banner-summary">{summary}</div>}
      <ScrollArea key={bodyKey} className={`banner-body min-h-0 ${fullHeight ? "flex-1" : ""}`}>
        <div className="banner-body-content px-3 py-3">{children}</div>
      </ScrollArea>
      {/* #729 footer 槽:正文井之后的钉底段。shrink-0 + 壳体 flex-col 限高链
          (max-h-86dvh → 井 min-h-0 → viewport 内滚)让 footer 在场时正文井自然被
          压缩内滚,钮组不随内容滚走;发丝分隔线与题行 border-b 同色对称(#729 拍板),
          水平内衬 px-3 与正文井对齐。 */}
      {footer != null && (
        <div className="banner-footer mt-1 shrink-0 border-t border-[rgba(217,185,92,0.35)] px-3 pt-1">
          {footer}
        </div>
      )}
    </div>
  );

  // 原地保留正文树。最小化时遮罩退出命中，横幅退出焦点栈。
  return (
    <DialogFocusScope
      asChild
      active={!peek.hidden && frontmost}
      restoreOnClose={!peek.hidden && frontmost}
    >
      <div
        className={`banner-overlay ${fullHeight ? "fixed" : "absolute"} inset-0 z-30 flex items-center justify-center`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={peek.minimize !== undefined ? TESTIDS.modalBackdrop : undefined}
        hidden={peek.hidden}
        aria-hidden={peek.hidden || undefined}
        inert={peek.hidden || undefined}
        style={{ backgroundColor: stacked ? OVERLAY_TINT_STACKED : OVERLAY_TINT }}
        onClick={(e) => {
          if (e.target !== e.currentTarget || peek.hidden || !frontmost) return;
          if (peek.minimize !== undefined) peek.minimize();
          else onClose?.();
        }}
      >
        {shellBody}
      </div>
    </DialogFocusScope>
  );
}
