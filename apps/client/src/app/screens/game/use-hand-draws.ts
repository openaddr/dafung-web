import { useLayoutEffect, useRef, type RefObject } from "react";
import { Motion } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { attachHandDraws, refreshHandDraws } from "@app/fx/hand-draw";
import { FX, scStage } from "@app/fx/timings";
import { hasOpenGameDialog } from "@app/hooks/dialog-stack";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";

/** 普通和应答牌架可能同时挂载。只取已排好、露在正文内的实际手牌位置。 */
function visibleCards(panel: HTMLElement) {
  const cards = new Map<number, HTMLElement>();
  if (hasOpenGameDialog()) return cards;
  const bounds = panel.getBoundingClientRect();
  const response = panel.querySelector(".reaction-rack");
  const rack = response === null ? bounds : response.getBoundingClientRect();
  const top = Math.max(bounds.top, rack.top);
  const bottom = Math.min(bounds.bottom, rack.bottom);
  for (const face of panel.querySelectorAll<HTMLElement>(
    ".stacked-hand-card[data-hand-index] > .match-card-frame",
  )) {
    const button = face.parentElement!;
    if (button.closest("[hidden], [inert]")) continue;
    const box = button.getBoundingClientRect();
    if (box.width > 0 && box.bottom > top && box.top < bottom)
      cards.set(Number(button.dataset.handIndex), face);
  }
  return cards;
}

export function useHandDraws(
  selfSeat: number,
  panelRef: RefObject<HTMLElement | null>,
  showResources: boolean,
) {
  const entry = useRef<HTMLButtonElement>(null);
  const reduced = usePrefersReducedMotion();
  const draws = useFxStore((s) => s.handDraws);
  useLayoutEffect(() => {
    if (reduced) return;
    // 切页和安全区变化都可能切换滚动层。捕获右栏和应答牌架的滚动，绘制时再读当前视口。
    const body = panelRef.current!.closest(".match-panel-body")!;
    const active = new Set<Animation>();
    let frame: number | null = null;

    function track(animation: Animation, back?: HTMLElement) {
      active.add(animation);
      animation.oncancel = animation.onfinish = () => {
        active.delete(animation);
        if (back) back.remove();
      };
    }

    function paint() {
      frame = null;
      // 建都还在落印时右栏尚未展开。由页签挂载那一拍交付开局摸牌。
      const tab = entry.current;
      if (tab === null || document.hidden) return;
      const cards = visibleCards(panelRef.current!);
      const duration = FX.handDrawMs;
      let delay = 0;
      for (const cue of draws.reveal(new Set(cards.keys()))) {
        if (cue.kind === "count") {
          const digits = document.querySelector(`[data-hand-count-seat="${cue.seat}"]`)!;
          track(
            digits.animate(
              { transform: ["scale(1)", "scale(1.14)", "scale(1)"] },
              { duration, easing: Motion.ease.sine },
            ),
          );
          continue;
        }
        if (cue.kind === "entry") {
          // 快查、应答和弹窗可挡住入口。只保留牌位，首次看到牌面时亮起。
          if (tab.closest("[hidden], [inert]") || hasOpenGameDialog()) continue;
          const back = document.createElement("i");
          back.className = "hand-draw-back";
          back.setAttribute("aria-hidden", "true");
          tab.append(back);
          track(
            back.animate(
              [
                { transform: "translate(-160%, -230%) rotate(-20deg)", opacity: 0 },
                { offset: 0.3, opacity: 1 },
                { offset: 0.8, opacity: 1 },
                { transform: "translate(0, 0) scale(.6)", opacity: 0 },
              ],
              { duration, delay, easing: Motion.ease.sine, fill: "both" },
            ),
            back,
          );
        } else {
          const face = cards.get(cue.handIndex)!;
          if (cue.kind === "rack") {
            // 整幅牌面飞入。排序和触区第一拍就位，按下即可中止飞行并选牌。
            track(
              face.animate(
                [
                  { transform: "translate(-120%, -16%) rotate(-12deg) scale(.72)", opacity: 0 },
                  { offset: 0.35, opacity: 1 },
                  { transform: "none", opacity: 1 },
                ],
                { duration, delay, fill: "backwards", easing: Motion.ease.out },
              ),
            );
          }
          track(
            face.parentElement!.animate(
              { opacity: [0, 1, 0] },
              {
                pseudoElement: "::after",
                duration: scStage(Motion.dur.slow),
                delay: cue.kind === "rack" ? delay + duration : 0,
                easing: Motion.ease.sine,
              },
            ),
          );
        }
        if (cue.kind !== "glow") delay += scStage(Motion.dur.instant);
      }
    }

    function refresh() {
      if (frame === null) frame = requestAnimationFrame(paint);
    }
    function stop() {
      for (const animation of active) {
        animation.finish();
        animation.cancel();
      }
      active.clear();
    }
    function onPress({ target }: Event) {
      if (target instanceof Node && panelRef.current!.contains(target)) stop();
    }
    function onScroll({ target }: Event) {
      if (
        target === panelRef.current ||
        (target instanceof Element && target.matches(".reaction-rack"))
      )
        refreshHandDraws();
    }
    const detach = attachHandDraws({
      draws,
      refresh,
      reset() {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        stop();
      },
    });
    body.addEventListener("pointerdown", onPress, true);
    body.addEventListener("scroll", onScroll, true);
    return () => {
      body.removeEventListener("pointerdown", onPress, true);
      body.removeEventListener("scroll", onScroll, true);
      detach();
    };
  }, [panelRef, selfSeat, reduced, draws]);
  // 选都结束后资源页才挂载，只在下一帧读一次最终位置。
  useLayoutEffect(refreshHandDraws, [showResources]);
  return entry;
}
