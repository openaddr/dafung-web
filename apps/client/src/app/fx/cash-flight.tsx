// 组件收口:器物豁免(永久)——铜钱只绘制归账演出。
import { memo, useEffectEvent, useLayoutEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import {
  anchorPosition,
  observeBoardViewport,
  type CityCenters,
} from "@app/components/board/board-viewport";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { cashArc, cashRadius, CITY_RING_RADIUS, POINT_MOTION } from "./effect-viewport";
import { useFxStore, type CashFlyFx } from "./fxStore";
import { highlightSeatCash, seatRail, seatRailClip, visibleSeatAnchor } from "./seat-cash";
import { FX } from "./timings";

/** 铜钱画笔与包络共用参数;飞行归账沿用同一素材。 */
export const COIN_STYLE = {
  "--fx-coin-halo-stroke": POINT_MOTION.coin.haloStroke,
  "--fx-coin-core-stroke": POINT_MOTION.coin.coreStroke,
  "--fx-coin-font-size": POINT_MOTION.coin.fontSize,
  "--fx-coin-spin": POINT_MOTION.coin.spin + "deg",
} as CSSProperties;

function cashBoard(): SVGSVGElement {
  const svg = document.getElementById("board") as SVGSVGElement | null;
  if (!svg) throw new Error("cash-fly:#board 不在文档(对局屏接线 bug)");
  return svg;
}

/** 只在本次起飞或重排中共用读数。同席多笔只读一次余额位置，席旁短弧不取城心矩阵。 */
function measureCashPaths(centers: CityCenters) {
  const svg = cashBoard();
  const rail = seatRail();
  const clip = seatRailClip(rail);
  const targets = new Map<number, number | null>();
  let bounds: DOMRect;
  let ctm: DOMMatrix | null;
  return (seat: number, from: CashFlyFx["from"]) => {
    let cashY = targets.get(seat);
    if (cashY === undefined) {
      const el = rail.querySelector(`[data-testid="${TESTIDS.seatCash(seat)}"]`);
      if (!el) throw new Error(`cash-fly:席位 #${seat} 的现金数字元素不存在(接线 bug)`);
      const r = visibleSeatAnchor(rail, el, clip);
      cashY = r === null ? null : r.top + r.height / 2;
      targets.set(seat, cashY);
    }
    if (cashY === null) return null;
    bounds ??= svg.getBoundingClientRect();
    let origin;
    if (from.nearSeat) {
      origin = { x: bounds.left + 3 * cashRadius, y: cashY };
    } else {
      ctm ??= svg.getScreenCTM();
      if (!ctm) throw new Error("cash-fly:#board getScreenCTM 不可用");
      const city = anchorPosition(centers, from);
      const offset = from.afterHit ? CITY_RING_RADIUS : 0;
      origin = new DOMPoint(city.x - offset, city.y - offset / 2).matrixTransform(ctm);
    }
    const { x, y, cx, cy, endX, endY } = cashArc(origin, bounds, cashY);
    return `path('M ${x} ${y} Q ${cx} ${cy} ${endX} ${endY}')`;
  };
}

/** 屏外和减动都直接交接，只有真飞抵的铜钱点亮余额。旧动画结束时不能重复认领。 */
function settleCashFly(id: number, visibleSeat?: number): void {
  const arrived = useFxStore.getState().removeCashFly(id);
  if (!arrived) return;
  if (visibleSeat !== undefined) highlightSeatCash(visibleSeat);
  arrived.onArrival?.();
}

interface CashPath {
  seat: number;
  centers: CityCenters;
  path: string;
}

function CashFlights({ flies, centers }: { flies: CashFlyFx[]; centers: CityCenters }) {
  const seats = useGameStore(
    useShallow(({ snapshot }) => snapshot && new Map(snapshot.players.map((p, i) => [p.id, i]))),
  );
  if (!seats) throw new Error("cash-fly:快照缺位(接线 bug)");
  const [paths, setPaths] = useState(() => new Map<number, CashPath>());
  // 增减在途记录只补新弧线。坐标变化才重排全部，统一读完位置再交接屏外款项。
  const place = useEffectEvent((reproject: boolean) => {
    const next = new Map<number, CashPath>();
    const outside: number[] = [];
    let changed = false;
    let measure: ReturnType<typeof measureCashPaths> | undefined;
    for (const { id, playerId, from } of flies) {
      const seat = seats.get(playerId);
      if (seat === undefined) throw new Error(`cash-fly:收账玩家 ${playerId} 不在快照(接线 bug)`);
      const old = paths.get(id);
      const sameTarget = old && old.seat === seat && old.centers === centers;
      if (!reproject && sameTarget) {
        next.set(id, old);
        continue;
      }
      measure ??= measureCashPaths(centers);
      const path = measure(seat, from);
      if (path === null) outside.push(id);
      else if (sameTarget && old.path === path) {
        next.set(id, old);
      } else {
        changed = true;
        next.set(id, { seat, centers, path });
      }
    }
    // 连续换窗通知可能合批，后一拍即使回到原位置也要覆盖前一拍的投影。
    if (measure) setPaths((current) => (!changed && current === paths ? current : next));
    for (const id of outside) settleCashFly(id);
  });
  useLayoutEffect(() => {
    place(false);
  }, [flies, seats, centers]);
  useLayoutEffect(() => {
    const svg = cashBoard();
    const rail = seatRail();
    const update = () => place(true);
    const stop = observeBoardViewport(svg, update);
    window.addEventListener("dafung-safe-area", update);
    window.addEventListener("resize", update);
    rail.addEventListener("scroll", update);
    return () => {
      stop();
      window.removeEventListener("dafung-safe-area", update);
      window.removeEventListener("resize", update);
      rail.removeEventListener("scroll", update);
    };
  }, []);
  return flies.map((fly) => <FlyCoin key={fly.id} fly={fly} route={paths.get(fly.id)} />);
}

/** 从发生城飞到收款席旁。提前收起与重排沿用同一笔归账。 */
const FlyCoin = memo(function FlyCoin({ fly, route }: { fly: CashFlyFx; route?: CashPath }) {
  const [duration] = useState(() => FX.cashFlyMs);
  if (!route) return null;
  const { seat, path } = route;
  return (
    <svg
      className="fx-cash-fly"
      data-after-hit={fly.from.afterHit}
      data-testid={TESTIDS.cashFly(seat)}
      viewBox={`-${cashRadius} -${cashRadius} ${cashRadius * 2} ${cashRadius * 2}`}
      width={cashRadius * 2}
      height={cashRadius * 2}
      aria-hidden="true"
      style={{
        ...COIN_STYLE,
        offsetPath: path,
        animationDuration: `${duration}ms`,
      }}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        settleCashFly(fly.id, seat);
      }}
    >
      {/* 铜钱雨同款素材语言:泉字金币(金圆底+墨字,#764 复用,色吃 token);
          金辉烤形同 Coin(#1140):halo 底圈替代 drop-shadow(飞行逐帧重跑滤镜)。 */}
      <circle className="coin-halo" r={POINT_MOTION.coin.radius} />
      <circle className="coin-core" r={POINT_MOTION.coin.radius} />
      <text y={POINT_MOTION.coin.baseline} textAnchor="middle">
        泉
      </text>
    </svg>
  );
});

/** 首枚起飞才挂上监听，最后一枚抵达、撤回或减动时整批卸下。 */
export function CashFlightLayer({ centers }: { centers: CityCenters }) {
  const cashFlies = useFxStore((s) => s.cashFlies);
  const reduced = usePrefersReducedMotion();
  useLayoutEffect(() => {
    // 中途切换时不再等 CSS 抵达。和正常抵达共用按 id 认领的出口，校准已撤回的铜钱不补响。
    if (!reduced) return;
    for (const { id } of cashFlies) settleCashFly(id);
  }, [cashFlies, reduced]);
  if (reduced || cashFlies.length === 0) return null;
  return createPortal(<CashFlights flies={cashFlies} centers={centers} />, document.body);
}
