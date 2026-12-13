import { afterAll, beforeAll, expect, it } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TESTIDS } from "@app/screens/game/testids";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

const touch = { bubbles: true, pointerType: "touch", pointerId: 5, isPrimary: true };

function down(card: Element) {
  act(() => {
    card.dispatchEvent(new PointerEvent("pointerdown", touch));
  });
}

function release(card: Element) {
  act(() => {
    card.dispatchEvent(new PointerEvent("pointerup", touch));
    card.dispatchEvent(new PointerEvent("click", { ...touch, detail: 1 }));
  });
}

it("应答期间同名锦囊换位，旧触点不改选，新触点选中实际牌位", async () => {
  const { HandRack } = await import("@app/screens/game/HandRack");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const picks: number[] = [];
  const render = (hand: string[], slots: number[]) =>
    act(() => {
      root.render(
        <HandRack
          hand={hand}
          detailKey={null}
          onInspect={() => {
            throw new Error("轻触不应打开查阅");
          }}
          reaction={{
            seq: 3,
            playable: slots.map((handIndex) => ({ handIndex, cardId: "识破诡计" })),
            selection: null,
            onSelect: (handIndex) => picks.push(handIndex),
          }}
        />,
      );
    });
  const secondCounter = () =>
    host.querySelectorAll(`[data-testid="${TESTIDS.jinnangCard("识破诡计")}"]`)[1];
  try {
    render(["急行令", "火烧连营", "冲车", "识破诡计", "识破诡计"], [3, 4]);
    down(secondCounter());
    render(["识破诡计", "急行令", "识破诡计", "火烧连营", "冲车"], [0, 2]);
    release(secondCounter());
    expect(picks).toEqual([]);
    down(secondCounter());
    release(secondCounter());
    expect(picks).toEqual([2]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("响应窗接管右栏后，原手牌架尚未完成的长按和轻触不会弹出旧牌详情", async () => {
  const { HandRack } = await import("@app/screens/game/HandRack");
  const clock = installControlledClock();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const readings: string[] = [];
  try {
    act(() => {
      root.render(
        <HandRack
          hand={["火烧连营", "冲车"]}
          detailKey={null}
          onInspect={({ cardId }) => readings.push(cardId)}
        />,
      );
    });
    const card = host.querySelector(`[data-testid="${TESTIDS.jinnangCard("火烧连营")}"]`)!;
    for (const hold of [true, false]) {
      down(card);
      // 普通牌架保留挂载，响应窗另起牌架。
      host.hidden = true;
      if (hold) await clock.advance(500);
      release(card);
      expect(readings).toEqual([]);
      host.hidden = false;
    }
    down(card);
    await clock.advance(500);
    release(card);
    expect(readings).toEqual(["火烧连营"]);
  } finally {
    act(() => root.unmount());
    host.remove();
    clock.restore();
  }
});
