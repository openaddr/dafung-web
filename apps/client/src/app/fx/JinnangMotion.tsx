import type { BoardPos } from "@dafung/core/engine/board";
import { useLayoutEffect, useState, type CSSProperties } from "react";
import {
  anchorPosition,
  type BoardLayout,
  type CityCenters,
  type ViewBox,
} from "@app/components/board/board-viewport";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useFxStore, type PublicCardsFx } from "./fxStore";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { useMotionBeat } from "./use-motion-beat";
import { pawnEffect, type PublicCardsCue } from "./public-cards";
import { cardMotionMs, holdReadout, nextFrame } from "./timings";
import { JinnangArt, type ActionArt } from "./JinnangArt";

/** 只移动器物的小视口。即使跨整张沙盘夺宝，也不用创建覆盖沿途所有城池的画布。 */
function CardMotion({
  art,
  tile,
  at,
  delay = 0,
  duration = cardMotionMs(),
  back,
  bend,
  amount,
}: {
  art: ActionArt;
  tile: number;
  at: BoardPos;
  delay?: number;
  duration?: number;
  back?: BoardPos;
  bend?: BoardPos;
  amount?: number;
}) {
  const style = {
    "--card-beat": `${duration}ms`,
    "--card-delay": `${delay}ms`,
    ...(bend && { "--return-bend": `translate(${bend.x}px, ${bend.y}px)` }),
    ...(back && { "--return-to": `${back.x - at.x}px ${back.y - at.y}px` }),
  } as CSSProperties;
  return (
    <FxViewport
      box={pathEffectBox([at], art === "cityDamageBonus" ? 212 : art === "skipDraw" ? 182 : 148)}
      style={style}
      className={back && "fx-jade-flight"}
    >
      <g transform={`translate(${at.x} ${at.y})`} data-card-motion={art} data-tile={tile}>
        <g className="fx-card-motion" strokeLinejoin="round" strokeLinecap="round">
          <JinnangArt art={art} />
        </g>
        {amount !== undefined && (
          <text
            className="fx-hone-amount"
            x={44}
            y={0}
            fontSize={76}
            fontWeight={800}
            fill="var(--color-gold-bright)"
            stroke="var(--color-bg-deep)"
            strokeWidth={16}
            paintOrder="stroke"
            textAnchor="middle"
          >
            +{amount}
          </text>
        )}
      </g>
    </FxViewport>
  );
}

/** 只给本席这次窥探或换技留一拍。由排队转为亮牌时沿用同一次弹窗，不重新计时。 */
export function useCardDialogMotion(
  frame: PublicCardsFx | null,
  pending: readonly PublicCardsCue[],
  gameId: string,
  seat: number,
  swapPoint: string | null,
) {
  const reduced = usePrefersReducedMotion();
  const peekId = useFxStore((s) => (s.peek?.viewerSeat === seat ? s.peek.id : null));
  const dialog = peekId !== null ? "peek" : swapPoint !== null ? "skillSwap" : null;
  const [finished, setFinished] = useState<number | string | null>(null);
  const matches = (cue: Pick<PublicCardsCue, "gameId" | "table" | "aim" | "reading">) =>
    cue.gameId === gameId &&
    cue.table.kind === "jinnang" &&
    cue.table.root.seat === seat &&
    !cue.reading?.signal.aborted &&
    pawnEffect(cue)?.kind === dialog;
  const playing =
    !reduced &&
    dialog !== null &&
    ((frame !== null && !frame.aligned && matches(frame)) || pending.some(matches));
  const id = playing ? (peekId !== null ? peekId : swapPoint) : null;
  useLayoutEffect(() => {
    if (id === null) return;
    const timer = new AbortController();
    const { signal } = timer;
    const duration = cardMotionMs();
    async function reveal() {
      // 让沙盘先绘制，避免首帧布局吃掉睁眼或展牌的时间。
      await nextFrame(signal);
      await holdReadout(duration, signal);
      if (!signal.aborted) setFinished(id);
    }
    void reveal();
    return () => timer.abort();
  }, [id]);
  return id !== null && id !== finished ? dialog : null;
}

/** 棋边器物让出国号与城匾。上沿按每件器物展开后的外廓留白。 */
function pawnArtPosition({ x, y }: BoardPos, radius: number, fit: ViewBox, edge = 110): BoardPos {
  const above = y - radius - (edge - 26);
  const top = fit.y + edge;
  if (above >= top)
    return { x: Math.max(fit.x + edge, Math.min(x, fit.x + fit.w - edge)), y: above };
  // 靠上沿时向沙盘内侧展开，避免裁切，也不压在棋子和下方城匾上。
  const side = x < fit.x + fit.w / 2 ? 1 : -1;
  return { x: x + side * (radius + edge + 12), y: top };
}

/** 横向夺宝从棋顶掠过，双槽同城向两侧让开。纵向走棋侧，一开始就避开国号。 */
function jadeRoute(
  target: BoardPos,
  from: BoardPos,
  sameCity: boolean,
  targetRadius: number,
  radius: number,
  fit: ViewBox,
) {
  const dx = from.x - target.x;
  const dy = from.y - target.y;
  const across = Math.abs(dx) >= Math.abs(dy);
  const side = (target.x + from.x) / 2 < fit.x + fit.w / 2 ? 1 : -1;
  const edge = (pos: BoardPos, r: number, outward: number) => {
    // 顶排垂直净空不够。相邻城从两棋之间交接，同城的两枚棋子则从外沿起落。
    const tight = pos.y - r - 99 < fit.y + 110;
    const lateral = sameCity ? outward * 94 : tight ? -outward * (r + 58) : 0;
    const x = pos.x + (across ? lateral : side * (r + 85));
    return {
      x: Math.max(fit.x + 84, Math.min(x, fit.x + fit.w - 84)),
      y: Math.max(fit.y + (across && !sameCity ? 121 : 99), pos.y - (across ? r + 99 : 52)),
    };
  };
  const at = edge(target, targetRadius, -Math.sign(dx));
  const back = edge(from, radius, Math.sign(dx));
  const bend = across
    ? { x: 0, y: -Math.min(152, (at.y + back.y) / 2 - fit.y - 97) }
    : { x: side * Math.min(176, Math.abs(dy) / 4), y: 0 };
  return { at, back, bend };
}

/** 只认已经亮出的终判，棋子取宣布时的槽位。拆招印、征税飞钱、拼点和寻宝各走原有专场。 */
export function PawnCardMotion({ card, layout }: { card: PublicCardsFx; layout: BoardLayout }) {
  const reduced = usePrefersReducedMotion();
  const beat = useMotionBeat(card.pawnBeat);
  const { table, aim } = card;
  if (reduced || card.aligned || table.kind !== "jinnang" || !aim) return null;
  const effect = pawnEffect(card);
  if (!effect) return null;
  const art = effect.kind;
  const { centers, fit } = layout;
  // 有后续弹窗的两种动作随亮牌开始，与指示线并行。
  if (art === "peek" || art === "skillSwap") {
    const anchor = art === "peek" ? aim.lines[0].to : aim.from;
    const radius = art === "peek" ? aim.seatRadii![0] : aim.radius;
    return (
      <CardMotion
        art={art}
        tile={anchor.tileIndex}
        at={pawnArtPosition(anchorPosition(centers, anchor), radius, fit)}
        {...beat}
      />
    );
  }
  const from = anchorPosition(centers, aim.from);
  switch (art) {
    case "dismantle": {
      const { to } = aim.lines[0];
      return (
        <CardMotion
          art={table.dismantle!.discardedCardId === null ? "emptyGrip" : art}
          tile={to.tileIndex}
          at={pawnArtPosition(anchorPosition(centers, to), aim.seatRadii![0], fit, 138)}
          {...beat}
        />
      );
    }
    case "stealTreasure":
    case "skipDraw": {
      const [{ to }] = aim.lines;
      const target = anchorPosition(centers, to);
      const radius = aim.seatRadii![0];
      const path =
        art === "stealTreasure"
          ? jadeRoute(target, from, to.tileIndex === aim.from.tileIndex, radius, aim.radius, fit)
          : { at: pawnArtPosition(target, radius, fit, 150) };
      return <CardMotion art={art} tile={to.tileIndex} {...path} {...beat} />;
    }
    case "cityDamageBonus": {
      // 刃尖在上，枪尾留在棋边。上缘和末列收在沙盘内。
      const x = Math.max(fit.x + 110, Math.min(from.x + aim.radius + 42, fit.x + fit.w - 110));
      const y = Math.max(fit.y + 126, from.y - aim.radius - 89);
      return (
        <CardMotion
          art={art}
          amount={effect.amount}
          tile={aim.from.tileIndex}
          at={{ x, y }}
          {...beat}
        />
      );
    }
    case "extraTurn":
    case "marchBonus":
      return (
        <CardMotion
          art={art}
          tile={aim.from.tileIndex}
          at={pawnArtPosition(from, aim.radius, fit, art === "marchBonus" ? 138 : 116)}
          {...beat}
        />
      );
    default:
      return null;
  }
}

/** 拦停取实际行军终点，重连后的路迹不补演落地。 */
export function AmbushMotion({ centers }: { centers: CityCenters }) {
  const arrival = useFxStore(({ marchArrival }) =>
    marchArrival?.stage === "arrived" && marchArrival.interceptedBy && !marchArrival.aligned
      ? marchArrival
      : null,
  );
  const beat = useMotionBeat(arrival?.stopBeat);
  if (!arrival || !beat) return null;
  // 与驿道箭头共用相邻城心的中点，正下方的出口多让开一段城匾。
  const { tileIndex } = arrival;
  const { x, y } = centers[tileIndex];
  const next = centers[(tileIndex + 1) % centers.length];
  const dx = next.x - x;
  const dy = next.y - y;
  const horizontal = Math.abs(dx) > Math.abs(dy);
  const t = !horizontal && dy > 0 ? 0.57 : 0.5;
  const exit = { x: x + dx * t, y: y + dy * t - (horizontal ? 55 : 0) };
  return <CardMotion key={arrival.turn} art="ambush" {...beat} tile={tileIndex} at={exit} />;
}
