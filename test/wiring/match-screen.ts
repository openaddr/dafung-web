import type { GameController } from "@app/controllers/controller";
import { setController } from "@app/controllers/registry";
import { useFxStore } from "@app/fx/fxStore";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import type { GameEngine, SeatConfig } from "@dafung/core/engine/authority";
import { applyPlant, type PlantOp } from "@dafung/core/engine/planter";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEngine, MAP } from "../../scripts/engine-helpers";

/** 首座为本席。 */
export const SEATS: SeatConfig[] = [
  { name: "座 1", isBot: false, guohao: "魏" },
  { name: "座 2", isBot: true },
  { name: "座 3", isBot: true },
  { name: "座 4", isBot: true },
];

/** 用公共选都命令推进至 Playing。人类席选候选中格号最小的城。 */
export function seedPlayingEngine(seats = SEATS, seed = 67): GameEngine {
  const e = createEngine({
    seats,
    targetNetWorth: MAP.targetNetWorth,
    startingCash: MAP.startingCash,
    startingTreasures: MAP.startingTreasures,
    seed,
    mapId: "guanzhong",
  });
  while (e.phase === "Setup") {
    if (!e.aiSetupStep()) {
      const r = e.pickCapital(e.currentSetupPlayerIndex, Math.min(...e.offeredCapitals));
      if (!r.ok) throw new Error(`种局:选都被拒(${r.reason})`);
    }
  }
  if (e.phase !== "Playing") throw new Error(`种局:选都链后非 Playing(phase=${e.phase})`);
  return e;
}

export function q(scope: ParentNode, id: string): Element | null {
  return scope.querySelector(`[data-testid="${id}"]`);
}

/** 在 act 内派发冒泡点击，走 React 事件处理。 */
export function click(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** 详情与窥探弹层经 Portal 渲染到 body。 */
export const docQ = (id: string) => q(document, id);

/** 每组接线独立持有挂载点，清场后由用例恢复时钟。 */
export function matchScreenHost(resetFx = () => useFxStore.getState().resetFx()) {
  let mounted: { el: HTMLDivElement; root: Root } | null = null;

  function resetStores() {
    useGameStore.getState().reset();
    useNetStore.getState().reset();
    resetFx();
  }

  function mount(content: ReactElement) {
    const el = document.body.appendChild(document.createElement("div"));
    act(() => {
      mounted = { el, root: createRoot(el) };
      mounted.root.render(content);
    });
    return el;
  }

  function render(content: ReactElement) {
    act(() => mounted!.root.render(content));
  }

  function cleanup() {
    const root = mounted?.root;
    if (root) act(() => root.unmount());
    setController(null);
    resetStores();
    mounted?.el.remove();
    mounted = null;
  }

  /** 各组控制器自行决定本席可见内容，写入引擎后统一重灌。 */
  function mountPlaying<C extends GameController & { resync(remainingMs?: number): void }>(
    engine: GameEngine,
    controller: C,
    content: ReactElement,
  ) {
    setController(controller);
    act(() => controller.resync());
    function writeEngine(write: (game: GameEngine) => void, remainingMs?: number) {
      write(engine);
      act(() => controller.resync(remainingMs));
    }
    return {
      el: mount(content),
      controller,
      engine,
      snap: () => useGameStore.getState().snapshot!,
      writeEngine,
      plant: (op: PlantOp, remainingMs?: number) =>
        writeEngine((game) => applyPlant(game, op), remainingMs),
    };
  }
  return { mount, render, mountPlaying, resetStores, cleanup };
}
