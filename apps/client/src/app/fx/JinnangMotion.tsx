import type { BoardPos } from "@dafung/core/engine/board";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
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
import { useStopBeat } from "./useMarch";
import type { PublicCardsCue } from "./public-cards";
import { cardMotionMs, CITY_STRIKE, holdReadout, nextFrame } from "./timings";
import { JinnangArt, type ActionArt } from "./JinnangArt";

/** 只移动器物的小视口。即使跨整张沙盘夺宝，也不用创建覆盖沿途所有城池的画布。 */
function CardMotion({
  art,
  tile,
  at,
  delay = 0,
  duration = cardMotionMs(),
  back,
  amount,
}: {
  art: ActionArt;
  tile: number;
  at: BoardPos;
  delay?: number;
  duration?: number;
  back?: BoardPos;
  amount?: number;
}) {
  const style = {
    "--card-beat": `${duration}ms`,
    "--card-delay": `${delay}ms`,
    ...(back && { "--return-to": `${back.x - at.x}px ${back.y - at.y}px` }),
  } as CSSProperties;
  return (
    <FxViewport
      box={pathEffectBox([at], art === "cityDamageBonus" ? 212 : 148)}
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

function pawnEffect({ table, aim }: Pick<PublicCardsCue, "table" | "aim">) {
  if (!aim || table.kind !== "jinnang" || (table.stage !== "played" && table.stage !== "restored"))
    return null;
  return jinnangCardOf(table.root.cardId).effect;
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

/** 睁眼和展牌都让出国号。图稿向上含睫毛和退场，向下含牌角和棋子外环。 */
function dialogArtPosition({ x, y }: BoardPos, radius: number, fit: ViewBox): BoardPos {
  const edge = 110;
  const above = y - radius - 84;
  const top = fit.y + edge;
  if (above >= top)
    return { x: Math.max(fit.x + edge, Math.min(x, fit.x + fit.w - edge)), y: above };
  // 靠上沿时向沙盘内侧展开，避免裁切，也不压在棋子和下方城匾上。
  const side = x < fit.x + fit.w / 2 ? 1 : -1;
  return { x: x + side * (radius + edge + 12), y: top };
}

/** 只认已经亮出的终判，棋子取宣布时的槽位。拆招印、征税飞钱、拼点和寻宝各走原有专场。 */
export function PawnCardMotion({ card, layout }: { card: PublicCardsFx; layout: BoardLayout }) {
  const reduced = usePrefersReducedMotion();
  const { table, aim } = card;
  if (reduced || card.aligned || table.kind !== "jinnang" || !aim) return null;
  const effect = pawnEffect(card);
  if (!effect) return null;
  const art = effect.kind;
  const { centers, fit } = layout;
  const direct = table.rootSeq === null;
  // 有后续弹窗的两种动作随亮牌开始，与指示线并行。
  if (art === "peek" || art === "skillSwap") {
    const anchor = art === "peek" ? aim.lines[0].to : aim.from;
    const radius = art === "peek" ? aim.seatRadii![0] : aim.radius;
    return (
      <CardMotion
        art={art}
        tile={anchor.tileIndex}
        at={dialogArtPosition(anchorPosition(centers, anchor), radius, fit)}
      />
    );
  }
  const from = anchorPosition(centers, aim.from);
  switch (art) {
    case "stealTreasure":
    case "skipDraw": {
      const [{ to }] = aim.lines;
      const target = anchorPosition(centers, to);
      return (
        <CardMotion
          art={art}
          tile={to.tileIndex}
          at={{ x: target.x, y: target.y - 25 }}
          delay={direct ? CITY_STRIKE.source(aim.nearby) + CITY_STRIKE.card(aim.nearby) : 0}
          back={art === "stealTreasure" ? from : undefined}
        />
      );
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
          delay={direct ? CITY_STRIKE.source(aim.nearby) : 0}
        />
      );
    }
    case "extraTurn":
    case "marchBonus":
      return (
        <CardMotion
          art={art}
          tile={aim.from.tileIndex}
          at={{ x: from.x + aim.radius, y: from.y - 30 }}
          delay={direct ? CITY_STRIKE.source(aim.nearby) : 0}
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
  const beat = useStopBeat(arrival?.stopBeat);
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
