import { type CSSProperties, useLayoutEffect } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { CapitalFlag, capitalFlagBox, capitalFlagFoot } from "@app/components/board/CapitalFlag";
import { PawnFace } from "@app/components/board/TokenLayer";
import { anchorPosition, type BoardLayout } from "@app/components/board/board-viewport";
import { CITY_ART_BOX, TILE_SCALE, cityTransform } from "@app/components/board/city-scene";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useFxStore } from "./fxStore";
import { FxViewport } from "./FxViewport";
import "./bankruptcy-exit.css";

function FallingFlag({
  capital,
  fallMs,
  center,
}: {
  capital: BoardPos & { level: number };
  fallMs: number;
  center: number;
}) {
  const box = capitalFlagBox(capital);
  const foot = capitalFlagFoot(capital.level);
  const x = capital.x + foot.x * TILE_SCALE - box.x;
  const y = capital.y + foot.y * TILE_SCALE - box.y;
  return (
    <FxViewport
      box={box}
      className="fx-falling-flag"
      style={{
        transformOrigin: `${x}px ${y}px`,
        animationDuration: `${fallMs}ms`,
        ["--fall-direction" as string]: capital.x > center ? -1 : 1,
      }}
    >
      <g transform={cityTransform(capital)}>
        <CapitalFlag level={capital.level} />
      </g>
    </FxViewport>
  );
}

/** 出局者已交还槽位。原旗从旧立石倒下，棋子从旧槽退向盘内，不参与同城选席。 */
export function BankruptcyExit({ layout }: { layout: BoardLayout }) {
  const exit = useFxStore((s) => s.bankruptcyExit);
  const reduced = usePrefersReducedMotion();
  useLayoutEffect(() => {
    if (reduced && exit !== null) exit.finish();
  }, [exit, reduced]);
  if (exit === null || reduced) return null;
  const { event, fallMs, settleMs } = exit;
  const { centers, fit: view } = layout;
  const { x, y } = anchorPosition(centers, event.pawn);
  const center = view.x + view.w / 2;
  const middle = view.y + view.h / 2;
  // 上沿借用本行城楼上方的留白。其余行平移，避开上一行的城匾。
  const topRow = y < view.y - CITY_ART_BOX.y * TILE_SCALE;
  return (
    <div
      key={event.playerId}
      className="fx-bankruptcy-exit"
      style={{ "--exit-time": `${settleMs}ms` } as CSSProperties}
    >
      {/* 半幅墨色跟随旧槽，边角向内偏移。裁切由棋盘负责，顶栏和手牌照常可用。 */}
      <div
        className="fx-bankruptcy-shade"
        style={{
          left: x + (center - x) * 0.15,
          top: y + (middle - y) * 0.3,
          width: view.w * 0.8,
          height: view.h * 1.6,
        }}
      />
      <div
        className="fx-bankruptcy-ink"
        data-top-row={topRow || undefined}
        style={{
          left: x,
          top: y,
          ["--exit-direction" as string]: x > center ? -1 : 1,
        }}
      >
        <div className="fx-bankruptcy-mark">
          <PawnFace player={event} />
          <span className="fx-bankruptcy-verdict">破产</span>
        </div>
      </div>
      {event.capital !== null && (
        <FallingFlag
          capital={{ ...centers[event.capital.tileIndex], level: event.capital.level }}
          fallMs={fallMs}
          center={center}
        />
      )}
    </div>
  );
}
