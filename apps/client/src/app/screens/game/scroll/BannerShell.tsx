// 组件收口:替换技能、破产清算和领奖共用 DialogFocusScope、ScrollArea 和 Base UI 按钮。
// 题行与操作区固定，正文独立滚动。见 docs/design/组件收口.md。
import { useEffect, useRef, type ReactNode } from "react";
import type { useButtonTouch } from "@app/hooks/use-button-touch";
import { DialogFocusScope } from "@app/screens/shared/DialogFocusScope";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { Button } from "@base-ui/react/button";
import { OVERLAY_TINT, OVERLAY_TINT_STACKED } from "@app/hooks/use-dialog-drag";
// 叠层开栈(#767):同帧多弹层时上层遮罩减淡,计数器单源在 hook 文件
import { useDialogPeekSurface, useDialogStackSlot } from "@app/hooks/dialog-stack";
import { DialogMinimize } from "@app/components/ui/dialog-controls";
import type { DecisionReceipt } from "../decision-status";
import { missingFocus, SubmissionStatus } from "../MatchHeading";
import { SCROLL_TESTIDS as T } from "./testids";
import { TESTIDS } from "../testids";

interface BannerShellProps {
  title: string;
  receipt: DecisionReceipt;
  children: ReactNode;
  /** 固定操作区，不随正文滚动。 */
  footer: ReactNode;
  /** 决策所需的读数，固定在滚动井上方。 */
  summary: ReactNode;
  /** 与题名同列的读数和分类入口。 */
  headingAside: ReactNode;
  /** 有可撤销的步骤时，先退一步，保留卷轴。 */
  onBack?: () => void;
  /** 外层容器的 data-testid。 */
  testid?: string;
  /** 分页内容换页时重置正文的滚动位置。 */
  bodyKey?: string;
  className: string;
}

/** 确认框和终局共用的操作按钮。 */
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
  receipt,
  children,
  footer,
  summary,
  headingAside,
  onBack,
  testid,
  bodyKey,
  className,
}: BannerShellProps) {
  // 叠层开栈(#767):栈深>1 且本层为上层时
  // 遮罩消费减淡档 --mask-dim-stacked(alpha 单源 app.css,rgb 三元组与两档同族)。
  const peek = useDialogPeekSurface(true);
  const { stacked, frontmost, attachAccessory } = useDialogStackSlot(
    !peek.hidden,
    false,
    onBack ?? peek.minimize,
    peek.inGame,
  );
  const live = !peek.hidden && frontmost;
  const submitting = live && receipt !== null;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // 焦点栈记住来处后，仅在原操作失效且暂收处没有还焦时从题名读起。
    if (live && missingFocus()) heading.current!.focus({ preventScroll: true });
  }, [live]);

  const shellBody = (
    <div
      ref={(node) => {
        peek.element.current = node;
      }}
      data-testid={testid ?? T.scrollShell}
      className={`banner-card banner-shell relative flex h-full w-full flex-col ${className}`}
    >
      <div
        data-banner-heading={peek.minimize !== undefined || undefined}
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
          ref={heading}
          tabIndex={-1}
          data-testid={T.scrollTitle}
          data-submitting={submitting || undefined}
          aria-live={live ? "polite" : "off"}
          aria-atomic="true"
          className="m-0 font-title text-[26px] tracking-[4px] text-gold-bright"
        >
          {submitting ? <SubmissionStatus receipt={receipt} /> : title}
        </h2>
        {headingAside}
        {peek.accessory && !peek.hidden && (
          <span ref={attachAccessory} className="game-dialog-accessory" />
        )}
        {peek.minimize !== undefined && <DialogMinimize onClick={peek.minimize} />}
      </div>
      <div className="banner-summary">{summary}</div>
      {live && !peek.accessory && <div ref={attachAccessory} className="banner-error" />}
      {/* 只让正文滚动，保留题行、决策读数和底部操作。 */}
      <ScrollArea key={bodyKey} className="banner-body min-h-0 flex-1">
        <div className="banner-body-content px-3 py-3">{children}</div>
      </ScrollArea>
      <div className="banner-footer mt-1 shrink-0 border-t border-[rgba(217,185,92,0.35)] px-3 pt-1">
        {footer}
      </div>
    </div>
  );

  // 原地保留正文树。最小化时遮罩退出命中，横幅退出焦点栈。
  return (
    <DialogFocusScope active={!peek.hidden && frontmost} restoreOnClose={!peek.hidden && frontmost}>
      <div
        className="banner-overlay fixed inset-0 z-30 flex items-center justify-center"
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
          peek.minimize?.();
        }}
      >
        {shellBody}
      </div>
    </DialogFocusScope>
  );
}
