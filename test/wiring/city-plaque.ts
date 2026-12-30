import { spyOn } from "bun:test";

/** 让沙盘按现有横屏尺寸挂载受击读数。接线只核对每城的公开结果。 */
export function measureStrikeBoard() {
  return spyOn(SVGSVGElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: SVGSVGElement,
  ) {
    return new DOMRect(0, 0, this.clientWidth, this.clientHeight);
  });
}

export function compactStrike(el: ParentNode, tile: number) {
  return el.querySelector(`[data-strike-tile="${tile}"][data-in-plaque] + .fx-city-compact`)!
    .textContent;
}
