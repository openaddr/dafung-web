import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { readBoardOccupancy, type BoardRect } from "@app/components/board/board-occupancy";
import { observeBoardViewport } from "@app/components/board/board-viewport";
import { cityPlacement } from "@app/fx/city-placement";
import { strikeReceiptFrames, type CityStrike, type StrikeFrame } from "@app/fx/city-strike";
import { markCapitalLossShown } from "./seat-edge-receipts";

type HitPositions = WeakMap<CityStrike, { city: BoardRect; hit: BoardRect }>;

function fireReceipt({ loss, group }: StrikeFrame) {
  return (
    loss?.origin === "fireBlast" ||
    loss?.origin === "fireWall" ||
    (group !== undefined && loss?.origin === "burning")
  );
}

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

/** 城格实扣、特写、整笔回执一次排完，避免逐城测量时互遮。 */
function positionReceipt(
  board: Element,
  receipt: HTMLElement,
  frame: StrikeFrame,
  hits: HitPositions,
) {
  const geometry = readBoardOccupancy(board, receipt);
  const flags = Array.from(board.querySelectorAll(".bv-capital-flag"), (flag) =>
    flag.getBoundingClientRect(),
  );
  const deltas = new Map<number, HTMLElement>();
  for (const node of board.querySelectorAll<HTMLElement>(".fx-city-delta"))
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
    let debit: BoardRect | null = null;
    if (node && loss?.capitalLoss && !loss.capitalLoss.toTreasury) {
      const rewards = node.querySelector(".city-capital-rewards");
      if (rewards) {
        debit = node.querySelector(".city-capital-debit")!.getBoundingClientRect();
        // 分行后收款印已离开文档流。换窗重排仍按完整一行试放。
        if (node.hasAttribute("data-split")) {
          const extra = rewards.getBoundingClientRect();
          delta = {
            width: debit.width + extra.width,
            height: Math.max(debit.height, extra.height),
          };
        }
      }
    }
    return { tile, city, strike, loss, node, anchor, debit, delta };
  });
  const bounds = { ...geometry, occupied: [...geometry.occupied, ...flags] };
  const size = receipt.getBoundingClientRect();
  const place = () => cityPlacement(bounds, marks, size, frame.strike.fireSource?.tileIndex);
  let placement = place();
  // 分池比实扣宽。仍能保留原位时只把收款印移进城匾，给每席留出可读的宽度。
  let split = false;
  for (const mark of marks) {
    if (mark.debit && placement.deltas.get(mark.tile) === null) {
      mark.delta = mark.debit;
      split = true;
    }
  }
  if (split) placement = place();
  if (deltas.size > 0) {
    const host = board.querySelector("#bv-fx")!.getBoundingClientRect();
    for (const { strike, tile, city, node, loss, debit, delta } of marks) {
      if (!node) continue;
      const spot = placement.deltas.get(tile);
      if (spot === undefined) throw new Error(`城况提示缺少占位：${tile}`);
      node.toggleAttribute("data-split", spot !== null && debit !== null && delta === debit);
      moveMark(node, host, spot);
      if (spot && !node.classList.contains("fx-city-closeup")) {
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
  // 单城锦囊的完整防盾对照始终在右栏，城边只留指回这座城的实扣。
  const singleCard =
    !frame.group &&
    frame.strike.cardId !== null &&
    frame.loss !== null &&
    (frame.loss.origin === "fortify" ||
      frame.loss.origin === "restore" ||
      frame.loss.origin === "jinnang");
  if (placement.receipt && !singleCard && !fireReceipt(frame)) {
    const { top, left } = placement.receipt;
    receipt.style.inset = `${top - geometry.bounds.top}px auto auto ${left - geometry.bounds.left}px`;
    return null;
  }
  const panel = board.closest(".game-layout")?.querySelector(".match-panel-receipts");
  if (!panel) throw new Error("城况回执缺少右栏状态区");
  return panel;
}

export function CityStrikeReceipt({
  frame,
  broadcastVisible,
  children,
}: {
  broadcastVisible: boolean;
  frame: StrikeFrame;
  children: ReactNode;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const hits = useRef<HitPositions>(new WeakMap());
  const panelReceipt = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<Element | null>(null);
  // 切页只撤下右翼的副本。沙盘仍要量取城格实扣和特写的位置。
  const destination = broadcastVisible ? panel : null;
  useLayoutEffect(() => {
    if (destination !== null && frame.stage === "paid") panelReceipt.current!.scrollTop = 0;
  }, [destination, frame.stage, frame.strike]);
  useLayoutEffect(() => {
    const receipt = slot.current!;
    const board = receipt.closest(".board-area");
    if (!board) throw new Error("城况回执缺少沙盘");
    const position = () => setPanel(positionReceipt(board, receipt, frame, hits.current));
    position();
    const resize = new ResizeObserver(position);
    resize.observe(receipt);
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
  // 火烧回执固定进右翼。沙盘副本只参与量取，初次选位前也不能亮出第二份。
  const measuring = panel !== null || fireReceipt(frame);
  return (
    <>
      <div
        ref={slot}
        className="strike-receipt"
        role="status"
        data-stage={frame.stage}
        aria-hidden={measuring}
        style={{ visibility: measuring ? "hidden" : "visible" }}
      >
        {children}
      </div>
      {destination &&
        createPortal(
          <div
            ref={panelReceipt}
            className="strike-receipt"
            role="status"
            data-stage={frame.stage}
            data-fire={fireReceipt(frame) || undefined}
          >
            {children}
          </div>,
          destination,
        )}
    </>
  );
}
