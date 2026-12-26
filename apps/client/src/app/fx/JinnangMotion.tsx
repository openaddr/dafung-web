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
import type { StrikeFrame } from "./city-strike";
import { useFxStore, type PublicCardsFx } from "./fxStore";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import type { PublicCardsCue } from "./public-cards";
import { cardMotionMs, CITY_STRIKE, holdReadout, nextFrame } from "./timings";
import { JinnangArt, type ActionArt } from "./JinnangArt";

/** 只移动器物的小视口。即使跨整张沙盘夺宝，也不用创建覆盖沿途所有城池的画布。 */
function CardMotion({
  art,
  tile,
  at,
  delay = 0,
  back,
}: {
  art: ActionArt;
  tile: number;
  at: BoardPos;
  delay?: number;
  back?: BoardPos;
}) {
  const style = {
    "--card-beat": `${cardMotionMs()}ms`,
    "--card-delay": `${delay}ms`,
    ...(back && { "--return-to": `${back.x - at.x}px ${back.y - at.y}px` }),
  } as CSSProperties;
  return (
    <FxViewport box={pathEffectBox([at], 148)} style={style} className={back && "fx-jade-flight"}>
      <g transform={`translate(${at.x} ${at.y})`} data-card-motion={art} data-tile={tile}>
        <g className="fx-card-motion" strokeLinejoin="round" strokeLinecap="round">
          <JinnangArt art={art} />
        </g>
      </g>
    </FxViewport>
  );
}

function pawnEffect({ table, aim }: Pick<PublicCardsCue, "table" | "aim">) {
  if (!aim || table.kind !== "jinnang" || (table.stage !== "played" && table.stage !== "restored"))
    return null;
  return jinnangCardOf(table.root.cardId).effect.kind;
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
    pawnEffect(cue) === dialog;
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
  const art = pawnEffect(card);
  if (!art) return null;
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
    case "extraTurn":
    case "marchBonus":
    case "cityDamageBonus":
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

/** 拦停取实际行军终点。先亮出的应答牌和重连后的路迹都不代替落地。 */
export function AmbushMotion({ centers }: { centers: CityCenters }) {
  const arrival = useFxStore(({ marchArrival }) =>
    marchArrival?.stage === "arrived" && marchArrival.interceptedBy && !marchArrival.aligned
      ? marchArrival
      : null,
  );
  if (!arrival) return null;
  const { x, y } = centers[arrival.tileIndex];
  return (
    <CardMotion key={arrival.turn} art="ambush" tile={arrival.tileIndex} at={{ x, y: y - 72 }} />
  );
}

/** 只在确实加盾、回防或熄火的回执上动。到期、回都和升级均不套用锦囊图案。 */
export function CityAidMotion({ frame, center }: { frame: StrikeFrame; center: BoardPos }) {
  const { stage, strike } = frame;
  if (strike.cardId === null) return null;
  const art =
    stage === "fortify" || stage === "purify"
      ? stage
      : stage === "restore" && strike.cardId === "修缮"
        ? "mend"
        : stage === "restore" && strike.cardId === "增援"
          ? "reinforce"
          : null;
  if (!art) return null;
  return <CardMotion art={art} tile={strike.tileIndex} at={{ x: center.x, y: center.y - 76 }} />;
}
