import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { HandRackPosition } from "@app/screens/game/HandRack";
import { createRackPreview } from "@app/screens/game/use-hand-rack-gesture";
import { TESTIDS } from "@app/screens/game/testids";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

const touch = { bubbles: true, pointerType: "touch", pointerId: 5, isPrimary: true };

function point(card: Element, type: string, clientX = 0, clientY = 0, visible = card) {
  // happy-dom 不绘制牌面，分别提供 WebView 派发目标和触点下可见的最上层元素。
  using _hit = spyOn(document, "elementFromPoint").mockReturnValue(visible);
  act(() => {
    card.dispatchEvent(new PointerEvent(type, { ...touch, clientX, clientY }));
    if (type === "pointerup")
      card.dispatchEvent(new PointerEvent("click", { ...touch, detail: 1 }));
  });
}

it("火烧连营可点末字撤选、滑到冲车换选，松手事件迟到也能区分轻触和长按", async () => {
  const { HandRack } = await import("@app/screens/game/HandRack");
  const clock = installControlledClock({ monotonic: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const picks: (number | null)[] = [];
  const readings: string[] = [];
  const hand = ["冲车", "火烧连营", "冲车"];
  const options = hand.map((id, handIndex) => ({ id, handIndex, label: id, available: true }));
  try {
    act(() =>
      root.render(
        <HandRack
          preview={createRackPreview()}
          hand={hand}
          detailKey={null}
          onInspect={({ key }) => readings.push(key)}
          playWindow={{
            options,
            targeting: false,
            selected: options[1],
            selectedHandIndex: 1,
            canSelect: true,
            onSelect: (choice) => picks.push(choice === null ? null : choice.handIndex!),
          }}
        />,
      ),
    );
    const fire = host.querySelector(`[data-testid="${TESTIDS.jinnangCard("火烧连营")}"]`)!;
    const [near, far] = host.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("冲车")}"]`);
    fire.getBoundingClientRect = () => new DOMRect(10, 8, 59, 78);
    near.getBoundingClientRect = () => new DOMRect(40, 20, 59, 78);
    far.getBoundingClientRect = () => new DOMRect(70, 20, 59, 78);
    point(fire, "pointerdown", 62, 80);
    point(fire, "pointerup", 64, 80);
    expect(picks.splice(0)).toEqual([null]);

    for (const interrupt of [
      "pointercancel",
      "lostpointercapture",
      "blur",
      "outside",
      "vertical",
    ]) {
      point(near, "pointerdown", 60, 94);
      if (interrupt === "blur")
        act(() => {
          window.dispatchEvent(new Event("blur"));
        });
      else if (interrupt === "outside") point(near, "pointermove", 180, 94);
      else if (interrupt === "vertical") point(near, "pointermove", 61, 60);
      else point(near, interrupt, 60, 94);
      point(near, "pointerup", 60, 94);
    }
    expect(picks).toEqual([]);

    // 安卓短触的按下、松开同一时间戳，松开晚了 760 毫秒才送到应用。
    point(near, "pointerdown", 60, 94);
    const lateRelease = new PointerEvent("pointerup", { ...touch, clientX: 60, clientY: 94 });
    await clock.advance(760);
    act(() => {
      near.dispatchEvent(lateRelease);
    });
    expect(readings).toEqual([]);
    expect(picks.splice(0)).toEqual([0]);

    point(near, "pointerdown", 60, 94);
    await clock.advance(500);
    expect(readings).toEqual([]);
    point(near, "pointerup", 60, 94);
    expect(readings).toEqual(["冲车:0"]);
    expect(picks).toEqual([]);

    point(fire, "pointerdown", 20, 55);
    point(fire, "pointermove", 90, 55);
    await clock.advance(500);
    expect(picks).toEqual([]);
    point(fire, "pointerup", 50, 55);
    expect(picks).toEqual([0]);
    expect(readings).toEqual(["冲车:0"]);
  } finally {
    act(() => root.unmount());
    host.remove();
    clock.restore();
  }
});

it("上张公开牌退场时，按住和接续草选共用占位，取消后交还空间", async () => {
  const { HandRack } = await import("@app/screens/game/HandRack");
  const host = document.createElement("div");
  host.className = "match-panel";
  document.body.append(host);
  const root = createRoot(host);
  const preview = createRackPreview();
  const option = { id: "急行令", handIndex: 0, label: "急行令", available: true };
  let picked = false;
  const render = (shown: boolean) =>
    act(() =>
      root.render(
        <>
          <div className="match-panel-cards">
            {shown && (
              <div className="public-card-row">
                <div className="public-card-table" />
              </div>
            )}
          </div>
          <HandRack
            hand={[option.id]}
            preview={preview}
            detailKey={null}
            onInspect={() => {}}
            playWindow={{
              options: [option],
              targeting: false,
              canSelect: true,
              selected: picked ? option : null,
              selectedHandIndex: picked ? 0 : null,
              onSelect: (card) => {
                picked = card !== null;
                render(false);
              },
            }}
          />
        </>,
      ),
    );
  try {
    render(true);
    const panel = host.querySelector(".match-panel-cards")!;
    const card = host.querySelector(`[data-testid="${TESTIDS.jinnangCard(option.id)}"]`)!;
    point(card, "pointerdown");
    render(false);
    expect(panel.hasAttribute("data-rack-reserved")).toBe(true);
    point(card, "pointerup");
    expect(picked).toBe(true);
    expect(panel.hasAttribute("data-rack-reserved")).toBe(true);
    point(card, "pointerdown");
    point(card, "pointerup");
    expect(picked).toBe(false);
    expect(panel.hasAttribute("data-rack-reserved")).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("第二组冲车扣除后，暂收应答和作废都留在第二组，再选用扣牌后的牌位", async () => {
  const { HandRack } = await import("@app/screens/game/HandRack");
  const host = document.createElement("div");
  const style = document.createElement("style");
  style.textContent = `[data-testid="${TESTIDS.jinnangHand}"] { width: 202px; }
    [data-hand-index] { width: 49.5px; }`;
  document.head.append(style);
  document.body.append(host);
  const root = createRoot(host);
  const memory = { current: null as HandRackPosition | null };
  const preview = createRackPreview();
  const picks: number[] = [];
  const render = (hand: string[], scope: string, memoryScope = "本局本席") =>
    act(() => {
      root.render(
        <HandRack
          preview={preview}
          memory={memory}
          scope={scope}
          memoryScope={memoryScope}
          hand={hand}
          detailKey={null}
          onInspect={() => {
            throw new Error("草选不应打开查阅");
          }}
          playWindow={
            scope === "应答"
              ? undefined
              : {
                  options: hand.map((id, handIndex) => ({
                    id,
                    handIndex,
                    label: id,
                    available: true,
                  })),
                  targeting: false,
                  selected: null,
                  selectedHandIndex: null,
                  canSelect: true,
                  onSelect: (choice) => picks.push(choice!.handIndex!),
                }
          }
        />,
      );
    });
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")!;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 202 });
  try {
    const rest = [
      ...Array(9).fill("投石"),
      ...Array(13).fill("冲车"),
      ...Array(5).fill("识破诡计"),
    ];
    render(["冲车", ...rest], "出牌");
    const next = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "下一组锦囊",
    )!;
    act(() => next.click());
    const ram = () => host.querySelector<HTMLButtonElement>('[aria-label="冲车，第 10 张"]');
    act(() => ram()!.click());
    expect(picks).toEqual([0]);
    act(() => root.render(null)); // 进入选目标，普通牌架卸载。
    render(rest, "应答");
    expect(ram()).not.toBeNull();
    render(rest, "作废后继续出牌");
    act(() => ram()!.click());
    expect(picks).toEqual([0, 9]);
    render(rest, "出牌", "另一局");
    expect(ram()).toBeNull();
  } finally {
    act(() => root.unmount());
    Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    host.remove();
    style.remove();
  }
});

async function mountReactionRack() {
  const { HandRack } = await import("@app/screens/game/HandRack");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const picks: number[] = [];
  const preview = createRackPreview();
  const render = (hand: string[], slots: number[], seq: number) =>
    act(() => {
      root.render(
        <HandRack
          preview={preview}
          hand={hand}
          detailKey={null}
          onInspect={() => {
            throw new Error("轻触不应打开查阅");
          }}
          reaction={{
            seq,
            playable: slots.map((handIndex) => ({ handIndex, cardId: "识破诡计" })),
            selection: null,
            onSelect: (handIndex) => picks.push(handIndex),
          }}
        />,
      );
    });
  return { host, root, picks, render };
}

it("安卓把排间触点交给上下牌时不草选，点到同名邻牌露边按可见牌的原牌位应答", async () => {
  const { host, root, picks, render } = await mountReactionRack();
  try {
    render(["识破诡计", "急行令", "识破诡计"], [0, 2], 1);
    const rack = host.querySelector(`[data-testid="${TESTIDS.jinnangHand}"]`)!;
    const [one, other] = rack.querySelectorAll(
      `[data-testid="${TESTIDS.jinnangCard("识破诡计")}"]`,
    );
    for (const y of [174, 175, 176, 177, 178, 179]) {
      const target = y <= 176 ? one : other;
      point(target, "pointerdown", 648, y, rack);
      point(target, "pointerup", 648, y);
    }
    expect(picks).toEqual([]);
    point(one, "pointerdown", 679, 169, other);
    point(other, "pointerup", 679, 169, one);
    expect(picks).toEqual([2]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("应答抬牌后邻牌向左移，横滑仍按起按时的同排左沿草选", async () => {
  const { host, root, picks, render } = await mountReactionRack();
  try {
    render(["识破诡计", "识破诡计"], [0, 1], 1);
    const [first, next] = host.querySelectorAll("button");
    first.getBoundingClientRect = () => new DOMRect(632.53, 90, 63, 83);
    next.getBoundingClientRect = () => new DOMRect(664.81, 90, 63, 83);
    point(first, "pointerdown", 648, 132);
    next.getBoundingClientRect = () => new DOMRect(660.54, 90, 63, 83);
    point(first, "pointermove", 663, 132);
    point(first, "pointerup", 663, 132);
    expect(picks).toEqual([0]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("换牌时旧触点的兼容点击落在邻牌或空白，松手仍只选新牌，真正失焦则撤销", async () => {
  const { host, root, picks, render } = await mountReactionRack();
  try {
    render(["识破诡计", "识破诡计"], [0, 1], 1);
    const rack = host.querySelector<HTMLElement>(`[data-testid="${TESTIDS.jinnangHand}"]`)!;
    const [old, current] = rack.querySelectorAll("button");
    const previous = { ...touch, pointerId: 4 };
    for (const target of [old, rack]) {
      current.focus();
      act(() => {
        using _hit = spyOn(document, "elementFromPoint").mockReturnValue(old);
        old.dispatchEvent(new PointerEvent("pointerdown", previous));
        old.dispatchEvent(new PointerEvent("pointerup", previous));
      });
      point(current, "pointerdown");
      act(() => {
        // happy-dom 不执行 WebView 的兼容按下默认移焦，补上未阻止时的焦点变化。
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
        if (target.dispatchEvent(down)) {
          if (target === rack) current.blur();
          else old.focus();
        }
        target.dispatchEvent(new PointerEvent("click", { ...previous, detail: 1 }));
      });
      expect(picks).toEqual([0]);
      point(current, "pointerup");
      expect(picks.splice(0)).toEqual([0, 1]);
    }
    point(current, "pointerdown");
    act(() => current.blur());
    point(current, "pointerup");
    expect(picks).toEqual([]);
    act(() => current.click());
    expect(picks).toEqual([1]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("应答期间同名锦囊换位或换窗，旧触点不改选，新触点选中实际牌位", async () => {
  const { host, root, picks, render } = await mountReactionRack();
  const secondCounter = () =>
    host.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("识破诡计")}"]`)[1];
  try {
    render(["急行令", "火烧连营", "冲车", "识破诡计", "识破诡计"], [3, 4], 3);
    point(secondCounter(), "pointerdown");
    const shifted = ["识破诡计", "急行令", "识破诡计", "火烧连营", "冲车"];
    render(shifted, [0, 2], 3);
    point(secondCounter(), "pointerup");
    point(secondCounter(), "pointerdown");
    render(shifted, [0, 2], 4);
    point(secondCounter(), "pointerup");
    expect(picks).toEqual([]);
    point(secondCounter(), "pointerdown");
    point(secondCounter(), "pointerup");
    expect(picks).toEqual([2]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("响应窗接管右栏后，原手牌架尚未完成的长按和轻触不会弹出旧牌详情", async () => {
  const { HandRack } = await import("@app/screens/game/HandRack");
  const clock = installControlledClock({ monotonic: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const readings: string[] = [];
  try {
    act(() => {
      root.render(
        <HandRack
          preview={createRackPreview()}
          hand={["火烧连营", "冲车"]}
          detailKey={null}
          onInspect={({ cardId }) => readings.push(cardId)}
        />,
      );
    });
    const card = host.querySelector(`[data-testid="${TESTIDS.jinnangCard("火烧连营")}"]`)!;
    for (const hold of [true, false]) {
      point(card, "pointerdown");
      // 普通牌架保留挂载，响应窗另起牌架。
      host.hidden = true;
      if (hold) await clock.advance(500);
      point(card, "pointerup");
      expect(readings).toEqual([]);
      host.hidden = false;
    }
    point(card, "pointerdown");
    await clock.advance(500);
    point(card, "pointerup");
    expect(readings).toEqual(["火烧连营"]);
  } finally {
    act(() => root.unmount());
    host.remove();
    clock.restore();
  }
});
