import { expect, it } from "bun:test";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

it("接线测试使用安卓横屏标准视口", async () => {
  ensureHappyDom();
  try {
    expect([window.innerWidth, window.innerHeight]).toEqual([844, 390]);
  } finally {
    await releaseHappyDom();
  }
});
