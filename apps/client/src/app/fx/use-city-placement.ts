import { useLayoutEffect, useRef } from "react";
import { readBoardOccupancy, type BoardRect } from "@app/components/board/board-occupancy";
import { observeBoardViewport } from "@app/components/board/board-viewport";
import { cityPlacement } from "./city-placement";
import { strikeReceiptFrames, type CityStrike, type StrikeFrame } from "./city-strike";
import { markCapitalLossShown } from "@app/screens/game/seat-edge-receipts";

type HitPositions = WeakMap<CityStrike, { city: BoardRect; hit: BoardRect }>;

/** 沙盘宿主负责缩放。这里把同拍量到的屏幕位置还原为宿主内的位移。 */
function moveMark(node: HTMLElement, host: BoardRect, spot: BoardRect | null) {
  // 始终量同一行。拥挤时只切换可见内容，重排不重新挂载或播放这一击。
  node.toggleAttribute("data-in-plaque", spot === null);
  node.style.visibility = spot ? "visible" : "hidden";
  if (spot)
    node.style.translate = `calc(${spot.left - host.left}px / var(--bv-world-scale)) calc(${spot.top - host.top}px / var(--bv-world-scale))`;
}

/** 从提示的最近边缘指向本城内侧。提示已经压在自己的屋面上时连线长度为零。 */
function pointToCity(mark: HTMLElement, spot: BoardRect, city: BoardRect) {
  const axis = (start: number, size: number, edge: number, span: number, end: number) => {
    const anchor = Math.max(edge + span * 0.15, Math.min(start + size / 2, end));
    const from = Math.max(0, Math.min(size, anchor - start));
    return { from, distance: anchor - start - from };
  };
  const x = axis(spot.left, spot.width, city.left, city.width, city.left + city.width * 0.85);
  // 下沿紧挨城匾读数，从下方指回只到格边。
  const y = axis(spot.top, spot.height, city.top, city.height, city.top + city.height);
  const length = Math.hypot(x.distance, y.distance);
  mark.toggleAttribute("data-leader", length > 0);
  if (length > 0) {
    const pixels = (value: number) => `calc(${value}px / var(--bv-world-scale))`;
    mark.style.setProperty("--leader-left", pixels(x.from));
    mark.style.setProperty("--leader-top", pixels(y.from));
    mark.style.setProperty("--leader-length", pixels(length));
    mark.style.setProperty("--leader-angle", `${Math.atan2(y.distance, x.distance)}rad`);
  }
}

/** 同拍排完各城实扣与特写，避免分别选位时互遮。 */
function positionMarks(board: Element, layer: HTMLElement, frame: StrikeFrame, hits: HitPositions) {
  const geometry = readBoardOccupancy(board, layer);
  const flags = Array.from(board.querySelectorAll(".bv-capital-flag"), (flag) =>
    flag.getBoundingClientRect(),
  );
  const deltas = new Map<number, HTMLElement>();
  for (const node of layer.querySelectorAll<HTMLElement>(".fx-city-delta"))
    if (node.childElementCount > 0) deltas.set(Number(node.dataset.strikeTile), node);
  // 只有火烧连营按回执顺序给己城留位。到期燃烧与护盾到期仍按原顺序排。
  const cities = frame.strike.fireSource
    ? strikeReceiptFrames(frame)
    : frame.group
      ? frame.group.cities
      : [frame];
  const marks = cities.map(({ strike, loss }) => {
    const tile = strike.tileIndex;
    const city = geometry.cities.get(tile)!;
    const node = deltas.get(tile);
    const previous = node?.classList.contains("fx-city-closeup") && hits.get(strike);
    // 只沿用同一击在当前取景下的原位。安全区变化后随城重新选位。
    const anchor =
      previous && previous.city.left === city.left && previous.city.top === city.top
        ? previous.hit
        : undefined;
    let delta: Pick<BoardRect, "width" | "height"> | null = node
      ? node.getBoundingClientRect()
      : null;
    // 交接与分银同时出现时，完整一行放不下便只把实收列在城旁，接城印回到城匾。
    // 都城保留原主实扣，分池印回到城匾。两种分行都只测量已经揭晓的内容。
    let separate: BoardRect | null = null;
    if (node && loss?.capitalLoss && !loss.capitalLoss.toTreasury) {
      const rewards = node.querySelector(".city-capital-rewards");
      if (rewards) {
        separate = node.querySelector(".city-capital-debit")!.getBoundingClientRect();
      }
    } else if (node && loss?.takeover) {
      const rewards = node.querySelector(".city-strike-rewards");
      if (rewards) separate = rewards.getBoundingClientRect();
    }
    if (node?.hasAttribute("data-split") && separate) {
      // 分行后另一段仅离开文档流。换窗时仍按完整一行试放，包含前击和旧火。
      const pieces = Array.from(node.children, (piece) => piece.getBoundingClientRect());
      delta = {
        width: pieces.reduce((sum, piece) => sum + piece.width, 0),
        height: Math.max(...pieces.map((piece) => piece.height)),
      };
    }
    return { tile, city, strike, loss, node, anchor, separate, delta };
  });
  const bounds = { ...geometry, occupied: [...geometry.occupied, ...flags] };
  let placement = cityPlacement(bounds, marks);
  // 分行时仍统一排布，不能遮住相邻城的读数。
  let split = false;
  for (const mark of marks) {
    if (mark.separate && placement.get(mark.tile) === null) {
      mark.delta = mark.separate;
      split = true;
    }
  }
  if (split) placement = cityPlacement(bounds, marks);
  if (deltas.size > 0) {
    const host = board.querySelector("#bv-fx")!.getBoundingClientRect();
    for (const { strike, tile, city, node, loss, separate, delta } of marks) {
      if (!node) continue;
      const spot = placement.get(tile);
      if (spot === undefined) throw new Error(`城况提示缺少占位：${tile}`);
      const divided = spot !== null && separate !== null && delta === separate;
      node.toggleAttribute("data-split", divided);
      moveMark(node, host, spot);
      if (spot && (!node.classList.contains("fx-city-closeup") || (divided && loss?.takeover))) {
        pointToCity(node, spot, city);
        if (loss && (loss.takeover || loss.impact === "capitalBreached"))
          hits.set(strike, { city, hit: spot });
      } else if (
        loss?.capitalLoss &&
        node.classList.contains("fx-city-capital") &&
        (spot === null || (spot.width > 0 && spot.height > 0))
      ) {
        // 紧凑城匾也已列出原主和完整实扣，屏外只需保留收款提示。
        markCapitalLossShown(loss.capitalLoss);
      }
    }
  }
}

/** 实扣与特写在特效宿主就地排布。亮牌、应答和手牌页都不持有受击读数。 */
export function useCityPlacement(frame: StrikeFrame | null) {
  const layer = useRef<HTMLDivElement>(null);
  const hits = useRef<HitPositions>(new WeakMap());
  useLayoutEffect(() => {
    if (!frame?.loss) return;
    const marks = layer.current!;
    const board = marks.closest(".board-area");
    if (!board) throw new Error("城况回执缺少沙盘");
    const position = () => positionMarks(board, marks, frame, hits.current);
    position();
    const resize = new ResizeObserver(position);
    const map = board.querySelector("#board");
    if (!map) throw new Error("城况回执缺少城格投影");
    const stop = observeBoardViewport(map, position);
    for (const item of board.querySelectorAll(
      "[data-strike-tile], .bv-capital-flag, .public-card-slot",
    ))
      resize.observe(item);
    // 活窗、选城、选人或安全区变化后仍需让出实际入口。只观察占位变动，不跟踪逐帧样式。
    const changes = new MutationObserver(position);
    changes.observe(board, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-edge",
        "data-city-target",
        "data-city-seat-location",
        "data-pressing",
      ],
    });
    return () => {
      stop();
      resize.disconnect();
      changes.disconnect();
    };
  }, [frame]);
  return layer;
}
