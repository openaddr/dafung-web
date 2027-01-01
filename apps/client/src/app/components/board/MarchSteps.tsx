import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Motion } from "@dafung/core/engine/theme";
import { marchRoad } from "@app/fx/effect-viewport";
import { useFxStore } from "@app/fx/fxStore";
import { marchStepSources, type MarchStepSource } from "@app/fx/march-bonuses";
import type {
  CapitalSupply,
  MarchArrival,
  MarchReadout,
  MarchTimeline,
} from "@app/fx/presentation";
import { useMotionBeat } from "@app/fx/use-motion-beat";
import { followMarch } from "@app/fx/useMarch";
import { MatchSeal } from "@app/screens/game/MatchHeading";
import type { BoardPlayer } from "./BoardView";
import { CAPITAL_FLAG_CLOTH } from "./CapitalFlag";
import type { CityCenters } from "./board-viewport";

const marks = {
  die: "M3 3h10v10H3Z",
  jinnang: "M1 2h3l5 6-5 6H1l5-6ZM8 2h3l5 6-5 6H8l5-6Z",
  trend: "M8 1 15 8 8 15 1 8Z",
  skill: "M9 1 2 9h5l-1 6 8-9H9Z",
  bonus: "M6 2h4v4h4v4h-4v4H6v-4H2V6h4Z",
};

/** 右翼来源和脚下刻度共用轮廓。 */
export function MarchMark({
  source,
  origin,
  direction,
}: {
  source: MarchStepSource;
  origin?: boolean;
  direction?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className="march-mark"
      data-source={source}
      data-march-origin={origin ? source : undefined}
      style={source === "jinnang" ? { rotate: direction } : undefined}
      viewBox="-2 -2 20 20"
    >
      <path d={marks[source]} strokeLinejoin="round" />
    </svg>
  );
}

/** 交枪或旗动到约三分之一时，从实际落点向前逐格划销，整段不超出同一拍。 */
export function CanceledStep({ arrival, step }: { arrival: MarchArrival; step: number }) {
  const beat = useMotionBeat(arrival.aligned ? undefined : arrival.stopBeat);
  const order = (step - arrival.walked) / (arrival.totalSteps - arrival.walked);
  return (
    <span
      className="march-void"
      style={
        beat && {
          animationDelay: `${beat.delay + beat.duration * (0.34 + order * 0.4)}ms`,
          animationDuration: `${beat.duration * 0.25}ms`,
        }
      }
    />
  );
}

/** 末格与右翼都用都城燕尾旗。方孔钱只认这次回都的补给，到席才填实。 */
export function MarchSupplyMark({ supply }: { supply?: CapitalSupply }) {
  const state = useFxStore(
    ({ pendingSupplies }) => supply && (pendingSupplies.includes(supply) ? "pending" : "paid"),
  );
  return (
    <svg aria-hidden="true" className="march-supply" viewBox="0 0 36 32" data-supply={state}>
      <path d="M3 2V30" stroke="currentColor" strokeWidth={4} strokeLinecap="round" />
      <path d={CAPITAL_FLAG_CLOTH} transform="translate(3 3)" fill="currentColor" />
      {supply && (
        <g strokeWidth={3}>
          <circle cx={24} cy={21} r={9} />
          <path d="M21 18h6v6h-6Z" />
        </g>
      )}
    </svg>
  );
}

/** 一种来源只送一次，棋子行至这段驿道的刻度时收光。静显、暂驻或查阅中不补飞。 */
function MarchTransfer({
  timeline,
  segment,
  die,
  source,
  mid,
  centers,
}: {
  timeline: MarchTimeline;
  segment: number;
  die: number;
  source: MarchStepSource;
  mid: number;
  centers: CityCenters;
}) {
  const target = useRef<HTMLSpanElement>(null);
  const token = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    // 选择技能、查城或应答可能已接手右翼，此时只有沙盘上的刻度。
    const origin = document.querySelector(`[data-march-origin="${source}"]`);
    if (!origin) return;
    const from = origin.getBoundingClientRect();
    const scroll = origin.closest("[data-peek-scroll]");
    if (scroll) {
      const area = scroll.getBoundingClientRect();
      if (from.top < area.top || from.bottom > area.bottom) return;
    }
    const delay = timeline.stops[segment].at;
    const duration = timeline.stops[segment + 1].at - delay;
    const to = target.current!.getBoundingClientRect();
    const x = from.left + from.width / 2 - to.left;
    const y = from.top + from.height / 2 - to.top;
    const node = token.current!;
    node.style.left = `${to.left}px`;
    node.style.top = `${to.top}px`;
    return followMarch(
      timeline,
      node.animate(
        [
          { transform: `translate(${x}px, ${y}px)`, opacity: 0.9, easing: Motion.ease.sine },
          { offset: mid, transform: "scale(0.85)", opacity: 1 },
          { transform: "scale(0.3)", opacity: 0 },
        ],
        { delay, duration, fill: "both" },
      ),
    );
  }, [timeline, segment, source, mid, centers]);
  return (
    <>
      <span className="bv-march-center" ref={target} />
      {createPortal(
        <span className="bv-march-transfer" aria-hidden="true" ref={token}>
          {source === "die" ? (
            <span className="march-face">{die}</span>
          ) : (
            <MarchMark source={source} />
          )}
        </span>,
        document.body,
      )}
    </>
  );
}

/** 只按起点与计划摆空刻度，看不到后续路段终点或拦检结果。环道重合时只铺一圈。 */
export function MarchSteps({
  centers,
  readout,
  players,
}: {
  centers: CityCenters;
  readout: MarchReadout;
  players: readonly BoardPlayer[];
}) {
  const { origin, walked, stage } = readout;
  const steps = marchStepSources(readout);
  // 提前到达时，按同一次落点读数的期限保留实走和作废两段。过期只留末格。
  const arrival = useFxStore((s) =>
    s.marchReadout === readout && stage === "arrived" ? readout : null,
  );
  const stopped = arrival && walked < steps.length;
  const timeline = stage === "moving" ? readout.timeline : undefined;
  const segment = stage === "moving" ? walked - readout.approach.length : 0;
  const moving = timeline && segment < timeline.stops.length - 1;
  return steps.slice(0, centers.length).map((source, index) => {
    if (stage === "arrived" && !stopped && index !== walked - 1) return null;
    const from = centers[(origin + index) % centers.length];
    const to = centers[(origin + index + 1) % centers.length];
    const { revealFrom, revealTo, style } = marchRoad([from, to]);
    const mid = (revealFrom + revealTo) / 2;
    const next = moving && index === walked;
    const last = index === walked - 1 ? arrival : null;
    return (
      <span
        key={index}
        aria-hidden="true"
        data-march-step={source}
        data-horizontal={from.y === to.y || undefined}
        data-walked={index < walked || undefined}
        data-void={(stopped && index >= walked) || undefined}
        data-next={next || undefined}
        style={{
          left: from.x + (to.x - from.x) * mid,
          top: from.y + (to.y - from.y) * mid,
        }}
      >
        {last?.interceptedBy ? (
          <MatchSeal player={players[last.interceptedBy.seat]} />
        ) : last?.ownCapital ? (
          <MarchSupplyMark supply={last.supply} />
        ) : (
          <MarchMark source={source} direction={style.rotate} />
        )}
        {arrival && index >= walked && <CanceledStep arrival={arrival} step={index} />}
        {next && steps[index - 1] !== source && (
          <MarchTransfer
            timeline={timeline}
            segment={segment}
            die={readout.die}
            source={source}
            mid={mid}
            centers={centers}
          />
        )}
      </span>
    );
  });
}
