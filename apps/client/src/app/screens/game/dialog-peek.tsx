import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { TargetActionButton } from "./TargetActionButton";
import { useGameDialogOpen, type DialogPeekSurface } from "@app/hooks/dialog-stack";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { Sym } from "@app/screens/shared/Sym";
import { TESTIDS } from "./testids";

const scrollViewport = '[data-slot="scroll-area-viewport"], [data-peek-scroll]';

function rememberScroll(surface: HTMLElement) {
  const viewports = Array.from(surface.querySelectorAll<HTMLElement>(scrollViewport));
  if (surface.matches(scrollViewport)) viewports.unshift(surface);
  const offsets = viewports.map((element) => ({
    element,
    top: element.scrollTop,
    left: element.scrollLeft,
  }));
  return () => {
    for (const { element, top, left } of offsets) {
      element.scrollTop = top;
      element.scrollLeft = left;
    }
  };
}

interface HiddenDialog extends DialogPeekSurface {
  restoreScroll: () => void;
}

type Dialogs = ReadonlyMap<string, HiddenDialog>;

function saveDialogs(
  dialogs: Iterable<DialogPeekSurface>,
  include: (dialog: DialogPeekSurface) => boolean,
) {
  const saved = new Map<string, HiddenDialog>();
  for (const dialog of dialogs) {
    if (dialog.element.current !== null && include(dialog)) {
      saved.set(dialog.id, { ...dialog, restoreScroll: rememberScroll(dialog.element.current) });
    }
  }
  return saved;
}

function restoreDialogs(dialogs: Dialogs) {
  for (const { restoreScroll } of dialogs.values()) restoreScroll();
}

interface Reading {
  dialogs: Dialogs;
  restorePanel: (() => void) | null;
  focus: HTMLElement | SVGElement | null;
}

export function useGameDialogPeek({
  enabled,
  priority,
  responding,
  accessory,
  panelRef,
}: {
  enabled: boolean;
  priority: string | null;
  responding: boolean;
  accessory: boolean;
  panelRef: RefObject<HTMLElement | null>;
}) {
  const gameLayout = useRef<HTMLDivElement>(null);
  const surfaces = useRef(new Map<string, DialogPeekSurface>());
  const [session, setSession] = useState<Dialogs | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const returnFocus = useRef(new Map<string, HTMLElement>());
  const afterRestore = useRef<(() => void) | null>(null);
  const restoreReading = useRef<Reading | null>(null);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const decisionMinimize = useRef<HTMLButtonElement>(null);
  const register = useCallback((surface: DialogPeekSurface) => {
    surfaces.current.set(surface.id, surface);
    return () => {
      surfaces.current.delete(surface.id);
      returnFocus.current.delete(surface.id);
      setSession((current) => {
        if (current === null || !current.has(surface.id)) return current;
        const remaining = new Map(current);
        remaining.delete(surface.id);
        return remaining.size > 0 ? remaining : null;
      });
    };
  }, []);

  // 反应与紧接着的本席抉择共用同一份查阅位置。抉择最小化时，可另开沙盘查阅。
  const suspendReading = useCallback(
    (active = document.activeElement) => {
      if (reading !== null) return;
      const dialogs = saveDialogs(
        surfaces.current.values(),
        (entry) => entry.decision === null && session?.has(entry.id) !== true,
      );
      const panel = panelRef.current;
      const restorePanel =
        panel === null || panel.hasAttribute("data-broadcast-scroll")
          ? null
          : rememberScroll(panel);
      // 自动进入应答时，读屏焦点也可能在席位格、棋子或资源页签。
      const focus =
        (active instanceof HTMLElement || active instanceof SVGElement) &&
        (gameLayout.current!.contains(active) ||
          Array.from(dialogs.values()).some(({ element }) => element.current?.contains(active)))
          ? active
          : null;
      setReading({ dialogs, restorePanel, focus });
    },
    [panelRef, reading, session],
  );
  useLayoutEffect(() => {
    if (enabled && (responding || priority !== null)) {
      suspendReading();
    } else if (reading !== null) {
      if (enabled) restoreReading.current = reading;
      setReading(null);
    }
  }, [enabled, priority, reading, responding, suspendReading]);
  useLayoutEffect(() => {
    if (reading !== null || restoreReading.current === null) return;
    const saved = restoreReading.current;
    restoreReading.current = null;
    restoreDialogs(saved.dialogs);
    if (panelRef.current?.hasAttribute("data-broadcast-scroll") !== true) saved.restorePanel?.();
    // Base UI 在弹层重新挂入焦点栈后解除 inert。期间若已接到下一问，撤回旧还焦。
    let returning = true;
    queueMicrotask(() => {
      if (
        returning &&
        saved.focus?.isConnected &&
        !saved.focus.closest("[hidden], [inert], :disabled")
      )
        saved.focus.focus({ preventScroll: true });
    });
    return () => {
      returning = false;
    };
  }, [panelRef, reading]);

  const minimize = useCallback(
    (id: string) => {
      const surface = surfaces.current.get(id);
      if (surface === undefined) return;
      const panel = surface.element.current;
      const activeElement = document.activeElement;
      const focusTarget =
        activeElement instanceof HTMLElement && panel?.contains(activeElement)
          ? activeElement
          : panel?.querySelector<HTMLElement>(`[data-testid="${TESTIDS.modalMinimize}"]`);
      const hidden = new Map(session);
      const visible = saveDialogs(
        surfaces.current.values(),
        (entry) =>
          !entry.inspection && !hidden.has(entry.id) && reading?.dialogs.has(entry.id) !== true,
      );
      for (const [key, entry] of visible) hidden.set(key, entry);
      if (focusTarget != null) returnFocus.current.set(surface.id, focusTarget);
      setSession(hidden);
    },
    [reading, session],
  );
  const restoredDialogs = useMemo(() => {
    if (session === null || priority === null) return session;
    const decisions = new Map(
      Array.from(session).filter(([, entry]) => entry.decision === priority),
    );
    return decisions.size === 0 ? null : decisions;
  }, [priority, session]);
  const peeking = enabled && restoredDialogs !== null && !responding;
  const hidden = useMemo(() => {
    if (reading === null) return session;
    return new Map([...reading.dialogs, ...(session ?? [])]);
  }, [reading, session]);
  useLayoutEffect(() => {
    if (peeking) restoreButton.current?.focus({ preventScroll: true });
  }, [peeking]);
  useLayoutEffect(() => {
    if (peeking) return;
    afterRestore.current?.();
    afterRestore.current = null;
  }, [peeking, hidden]);

  // 手动暂收与抉择打断都保留原窗口。只恢复本次点名的窗口，其他查阅仍等原有的返回时机。
  const reveal = useCallback(
    (dialogs: Dialogs, returnToDecision: boolean) => {
      const remaining = new Map(session);
      let focusTarget: HTMLElement | SVGElement | undefined;
      for (const id of dialogs.keys()) {
        remaining.delete(id);
        const target = returnFocus.current.get(id);
        if (target !== undefined) focusTarget = target;
        returnFocus.current.delete(id);
      }
      if (session !== null) setSession(remaining.size === 0 ? null : remaining);
      if (reading !== null) {
        const suspended = new Map(reading.dialogs);
        let focus = reading.focus;
        for (const [id, dialog] of dialogs) {
          if (suspended.delete(id) && focus && dialog.element.current?.contains(focus)) {
            focusTarget = focus;
            focus = null;
          }
        }
        // 必答抉择仍在，保留右栏阅读位置，避免再次暂停刚恢复的弹窗。
        if (suspended.size !== reading.dialogs.size)
          setReading({ ...reading, dialogs: suspended, focus });
      }
      afterRestore.current = () => {
        restoreDialogs(dialogs);
        if (focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
        else if (returnToDecision) decisionMinimize.current?.focus({ preventScroll: true });
      };
    },
    [session, reading],
  );

  const resumeMenu = useCallback(() => {
    if (hidden === null) return;
    const menu = new Map(Array.from(hidden).filter(([, dialog]) => dialog.menu));
    if (menu.size > 0) reveal(menu, false);
  }, [hidden, reveal]);

  return {
    gameLayout,
    resumeMenu,
    context: useMemo(
      () => ({ enabled, hidden, accessory, register, minimize }),
      [enabled, hidden, accessory, register, minimize],
    ),
    peeking,
    minimized: session !== null,
    readingSuspended: reading !== null,
    dialogsSuspended: reading !== null && reading.dialogs.size > 0,
    priorityReady: priority === null || reading !== null,
    restoreButton,
    decisionMinimize,
    minimizeDecision: () => {
      // 题头属于整栏，查图仍由当前决策点的正文保存报价、牌架位置和焦点。
      const surface = Array.from(surfaces.current.values()).find(
        (entry) => entry.decision === priority && !entry.inspection,
      );
      if (surface === undefined || priority === null) throw new Error("右栏缺少当前抉择");
      minimize(surface.id);
    },
    suspendReading,
    restore: () => {
      if (restoredDialogs !== null) reveal(restoredDialogs, priority !== null);
    },
  };
}

export function RestoreGameDialog({
  decision,
  locked,
  buttonRef,
  onRestore,
}: {
  decision: boolean;
  locked: boolean;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  onRestore: () => void;
}) {
  const dialogOpen = useGameDialogOpen();
  const touch = useButtonTouch(locked || dialogOpen ? null : decision);
  return (
    <div className="match-card-action-buttons">
      <TargetActionButton
        {...touch}
        ref={buttonRef}
        variant="primary"
        className="gap-1"
        data-testid={TESTIDS.modalRestore}
        disabled={locked}
        focusableWhenDisabled
        onClick={onRestore}
      >
        <Sym name="back" size={17} />
        {decision ? "返回抉择" : "返回弹窗"}
      </TargetActionButton>
    </div>
  );
}
