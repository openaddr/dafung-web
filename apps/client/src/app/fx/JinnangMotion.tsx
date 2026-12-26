import type { BoardPos } from "@dafung/core/engine/board";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type { CSSProperties } from "react";
import { anchorPosition, type CityCenters } from "@app/components/board/board-viewport";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { StrikeFrame } from "./city-strike";
import { useFxStore, type PublicCardsFx } from "./fxStore";
import { pathEffectBox } from "./effect-viewport";
import { FxViewport } from "./FxViewport";
import { cardMotionMs, CITY_STRIKE } from "./timings";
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

/** 只认已经亮出的终判，棋子取宣布时的槽位。拆招印、征税飞钱、拼点和寻宝各走原有专场。 */
export function PawnCardMotion({ card, centers }: { card: PublicCardsFx; centers: CityCenters }) {
  const reduced = usePrefersReducedMotion();
  const { table, aim } = card;
  if (reduced || card.aligned) return null;
  if (table.kind !== "jinnang" || (table.stage !== "played" && table.stage !== "restored") || !aim)
    return null;
  const art = jinnangCardOf(table.root.cardId).effect.kind;
  const from = anchorPosition(centers, aim.from);
  const direct = table.rootSeq === null;
  switch (art) {
    case "peek":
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
    case "skillSwap":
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
