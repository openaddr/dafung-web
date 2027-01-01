import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { skillById } from "@dafung/core/engine/skills";
import { prepareManualCover, startWarmup, warmupCardImages } from "@app/warmup";
import { useGameStore } from "@app/store/gameStore";
import { JINNANG_ART_URLS, MATCH_CARD_ART_ATLAS } from "@app/components/card/jinnang-art";
import { cardPaints, ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeEach(ensureHappyDom);
afterEach(releaseHappyDom);

it("冷启首触进手册时，首张技能画心已可绘制，无须等对局代码或空闲帧", async () => {
  using _image = spyOn(Image.prototype, "decode").mockResolvedValue(undefined);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await prepareManualCover();
    act(() => root.render(<MatchSkillCardFace skill={skillById("huogong")} />));
    const first = host.querySelector("canvas")!;
    expect(cardPaints.get(first)?.image.getAttribute("src")).toBe("/assets/skills/huogong.webp");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("首画后一直没有空闲，快进开架也能直接绘制公开目录的锦囊画心", async () => {
  Object.defineProperty(navigator, "webdriver", { value: false, configurable: true });
  Object.defineProperty(window, "requestIdleCallback", { value: () => 1, configurable: true });
  const frames: FrameRequestCallback[] = [];
  using _frame = spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) =>
    frames.push(callback),
  );
  const requests: string[] = [];
  let pending = 0;
  let peak = 0;
  using _image = spyOn(Image.prototype, "decode").mockImplementation(async function (
    this: HTMLImageElement,
  ) {
    requests.push(this.getAttribute("src")!);
    peak = Math.max(peak, ++pending);
    await Promise.resolve();
    pending--;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    startWarmup();
    expect(requests).toEqual([]);
    for (const frame of frames) frame(performance.now());
    await new Promise<void>((resolve) => setImmediate(resolve));
    act(() => root.render(<MatchJinnangCardFace cardId="急行令" />));
    expect(cardPaints.has(host.querySelector("canvas")!)).toBe(true);
    expect(requests.sort()).toEqual([...JINNANG_ART_URLS].sort());
    expect(peak).toBeLessThanOrEqual(4);
  } finally {
    act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, "requestIdleCallback");
    Reflect.deleteProperty(navigator, "webdriver");
  }
});

it("锦囊换架、亮牌和画布恢复直接取已解码的图集格，未完成的牌共用预热请求", async () => {
  Object.defineProperty(window, "requestIdleCallback", {
    value: (run: () => void) => run(),
    configurable: true,
  });
  const requests = new Map<string, HTMLImageElement>();
  const shotUrl = "/assets/jinnang/stone-shot.webp";
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  using _image = spyOn(Image.prototype, "decode").mockImplementation(async function (
    this: HTMLImageElement,
  ) {
    const url = this.getAttribute("src")!;
    if (!requests.has(url)) requests.set(url, this);
    if (url === shotUrl) {
      started.resolve();
      return pending.promise;
    }
    if (url === MATCH_CARD_ART_ATLAS) {
      Object.defineProperties(this, {
        naturalWidth: { value: 1100 },
        naturalHeight: { value: 550 },
      });
    }
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const warming = warmupCardImages();
  try {
    await started.promise;
    const atlas = requests.get(MATCH_CARD_ART_ATLAS);
    const stone = requests.get(shotUrl);
    expect(atlas !== undefined && stone !== undefined).toBe(true);
    // 首批未消化前，后面的珍宝不能一起挤进解码队列。
    expect(requests.has("/assets/treasures/v27-edict.webp")).toBe(false);
    await act(async () => root.render(<MatchJinnangCardFace cardId="火烧连营" />));
    act(() => root.render(null));
    act(() =>
      root.render(
        <>
          <MatchJinnangCardFace cardId="识破诡计" />
          <MatchJinnangCardFace cardId="火烧连营" />
          <MatchJinnangCardFace cardId="投石" />
        </>,
      ),
    );
    const [counter, fire, shot] = host.querySelectorAll("canvas");
    expect(cardPaints.get(counter)?.image === atlas).toBe(true);
    expect(cardPaints.get(counter)?.rect.slice(0, 4)).toEqual([550, 0, 275, 275]);
    expect(cardPaints.get(fire)?.image === atlas).toBe(true);
    expect(cardPaints.get(fire)?.rect.slice(0, 4)).toEqual([0, 0, 275, 275]);
    cardPaints.delete(fire);
    fire.dispatchEvent(new Event("contextrestored"));
    expect(cardPaints.get(fire)?.image === atlas).toBe(true);
    expect(cardPaints.has(shot)).toBe(false);
    pending.resolve();
    await warming;
    expect(requests.has("/assets/treasures/v27-edict.webp")).toBe(true);
    expect(cardPaints.get(shot)?.image === stone).toBe(true);
  } finally {
    pending.resolve();
    act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, "requestIdleCallback");
  }
});

it("首次选技时单张即可绘制，换牌或卸载后迟到的解码不改画面、不报旧错", async () => {
  const slow = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  using _image = spyOn(Image.prototype, "decode").mockImplementation(async function (
    this: HTMLImageElement,
  ) {
    if (this.getAttribute("src") === "/assets/skills/yuli.webp") return slow.promise;
    if (this.getAttribute("src") === "/assets/skills/suifeng.webp") return stale.promise;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = (id: string) => root.render(<MatchSkillCardFace skill={skillById(id)} />);
  try {
    act(() => show("yuli"));
    const old = host.querySelector("canvas")!;
    await act(async () => show("huogong"));
    const fire = host.querySelector("canvas")!;
    expect(cardPaints.get(fire)?.image.getAttribute("src")).toBe("/assets/skills/huogong.webp");
    await act(async () => slow.resolve());
    expect(cardPaints.get(fire)?.image.getAttribute("src")).toBe("/assets/skills/huogong.webp");
    if (old !== fire) expect(cardPaints.has(old)).toBe(false);
    act(() => show("suifeng"));
    act(() => root.render(null));
    await act(async () => stale.reject(new Error("细水长流解码失败")));
    expect(useGameStore.getState().hint).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
