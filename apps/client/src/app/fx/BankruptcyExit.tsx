import { type CSSProperties, useLayoutEffect } from "react";
import type { BoardPos } from "@dafung/core/engine/board";
import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint } from "@dafung/core/engine/theme";
import {
  CapitalFlag,
  capitalFlagBox,
  CAPITAL_FLAG_FOOT,
  CAPITAL_FLAG_ORIGIN,
} from "@app/components/board/CapitalFlag";
import { PawnFace } from "@app/components/board/TokenLayer";
import {
  anchorPosition,
  type BoardLayout,
  type ViewBox,
} from "@app/components/board/board-viewport";
import { CITY_PLAQUE } from "@app/components/board/city-plaque-geometry";
import { PlaqueSeal, plaqueSealWidth } from "@app/components/board/CityNamePlaque";
import { TILE_SCALE, cityTransform, type CityScene } from "@app/components/board/city-scene";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useFxStore } from "./fxStore";
import { FxViewport } from "./FxViewport";
import type { BankruptcyExitEvent } from "./presentation";

const BANK_WIDTH = 76;

/** 银两交给银行，划去的宝石只计已销毁的持有珍宝。 */
function BankReceipt({ sweptCash, treasureCount }: NonNullable<BankruptcyExitEvent["bank"]>) {
  return (
    <g fontFamily="var(--font-wenkai)" fontSize={16} dominantBaseline="central">
      <rect x={1} y={-17} width={BANK_WIDTH - 2} height={34} rx={3} fill="var(--color-bg-deep)" />
      <text
        x={BANK_WIDTH / 2}
        y={treasureCount ? -8 : 0}
        fill="var(--color-paper)"
        textLength={BANK_WIDTH - 6}
        lengthAdjust="spacingAndGlyphs"
      >
        银行{formatMoney(sweptCash)}
      </text>
      {treasureCount > 0 && (
        <g transform="translate(6 1)">
          <path
            d="M1 6 4 2h8l3 4-7 8zM1 6h14M5 2l3 12 3-12"
            fill="none"
            stroke="var(--color-gold)"
            strokeWidth={1.5}
          />
          <path d="M1 15 15 1" stroke="var(--color-danger)" strokeWidth={2.5} />
          <text x={41} y={7} fill="var(--color-danger)">
            销毁{treasureCount}
          </text>
        </g>
      )}
    </g>
  );
}

/** 无主城没有防御条。空出的位置短留原主席印，斜划与左翼的退场印相同。 */
function ReleasedCity({
  center,
  scale,
  maxWidth,
  bank,
  event,
}: {
  center: BoardPos;
  scale: number;
  maxWidth: number;
  bank: BankruptcyExitEvent["bank"];
  event: NonNullable<CityScene["state"]["releasedBy"]>;
}) {
  const unit = TILE_SCALE * scale;
  const seal = plaqueSealWidth(event.guohao);
  const width = seal + (bank ? BANK_WIDTH : 0);
  const horizontal = Math.min(1, maxWidth / width) * unit;
  const x = center.x - (width * horizontal) / 2;
  const y = center.y + CITY_PLAQUE.y * TILE_SCALE + (CITY_PLAQUE.height + 17) * unit;
  return (
    <FxViewport
      className="fx-released-city"
      box={{ x, y: y - 17 * unit, width: width * horizontal, height: 34 * unit }}
    >
      <g transform={`translate(${x} ${y}) scale(${horizontal} ${unit})`} textAnchor="middle">
        <g transform={`translate(${seal / 2} 0)`}>
          <g className="city-bankrupt-seal">
            <PlaqueSeal
              guohao={event.guohao}
              width={seal}
              seat={playerSealPaint(event.colorIndex)}
            />
          </g>
          <path
            d={`M${1 - seal / 2} 9L${seal / 2 - 1} -9`}
            stroke="var(--color-danger)"
            strokeWidth={3}
          />
        </g>
        {bank && (
          <g transform={`translate(${seal} 0)`}>
            <BankReceipt {...bank} />
          </g>
        )}
      </g>
    </FxViewport>
  );
}

function FallingFlag({
  capital,
  city,
  departingHere,
  fallMs,
  view,
}: {
  capital: BoardPos;
  city: CityScene;
  departingHere: boolean;
  fallMs: number;
  view: ViewBox;
}) {
  const box = capitalFlagBox(capital);
  const foot = CAPITAL_FLAG_FOOT;
  const x = capital.x + foot.x * TILE_SCALE;
  const y = capital.y + foot.y * TILE_SCALE;
  // 绕城墙旁的旗脚向宽的一侧倒下。按旗脚到上下沿的净距限制旋转时的放大。
  const radius = Math.hypot(box.width, box.height);
  const room = Math.min(y - view.y, view.y + view.h - y);
  return (
    <FxViewport
      box={box}
      className="fx-falling-flag"
      style={{
        transformOrigin: CAPITAL_FLAG_ORIGIN,
        animationDuration: `${fallMs}ms`,
        ["--fall-direction" as string]: x > view.x + view.w / 2 ? -1 : 1,
        ["--fall-scale" as string]: Math.min(1.35, room / radius),
      }}
    >
      <g transform={cityTransform(capital)}>
        <CapitalFlag
          tier={city.tier}
          occupantCount={city.state.occupantCount + (departingHere ? 1 : 0)}
        />
      </g>
    </FxViewport>
  );
}

/** 出局者已交还槽位。金旗在原都城倒下，棋子从旧槽退向盘内，不参与同城选席。 */
export function BankruptcyExit({
  layout,
  cities,
}: {
  layout: BoardLayout;
  cities: readonly CityScene[];
}) {
  const exit = useFxStore((s) => s.bankruptcyExit);
  const released = useFxStore((s) => s.releasedCities);
  const reduced = usePrefersReducedMotion();
  useLayoutEffect(() => {
    if (reduced && exit !== null) exit.finish();
  }, [exit, reduced]);
  if (!layout.projection) return null;
  const { centers, fit: view } = layout;
  const { scale, width } = layout.projection.plaque;
  // 银行清算只在原都城记一次。与退场印共用同一笔事件和截止，减动时也静留。
  const seals = cities.map(
    ({ state: { releasedBy }, tile }) =>
      releasedBy && (
        <ReleasedCity
          key={tile.index}
          center={centers[tile.index]}
          scale={scale}
          maxWidth={width}
          bank={
            released.find(({ event }) => event === releasedBy && event.capitalIndex === tile.index)
              ?.event.bank
          }
          event={releasedBy}
        />
      ),
  );
  if (exit === null || reduced) return seals;
  const { event, fallMs, settleMs } = exit;
  const { x, y } = anchorPosition(centers, event.pawn);
  const center = view.x + view.w / 2;
  const middle = view.y + view.h / 2;
  // 国号外圈、间距与斜印共用 104 × 48 的包络。窄行先让出城名，再约束起止两拍。
  const direction = x > center ? -1 : 1;
  const plaque = centers[event.pawn.tileIndex].y + CITY_PLAQUE.y * TILE_SCALE;
  const unit = Math.min(1 / layout.projection.viewport.scale, view.w / 104, (plaque - view.y) / 48);
  const offsetX = (distance: number) =>
    Math.max(
      view.x + 52 * unit,
      Math.min(view.x + view.w - 52 * unit, x + direction * distance * unit),
    ) - x;
  const offsetY = (lift: number) =>
    Math.max(view.y + 24 * unit, Math.min(plaque - 24 * unit, y - lift * unit)) - y;
  return (
    <div
      key={event.playerId}
      className="fx-bankruptcy-exit"
      style={{ "--exit-time": `${settleMs}ms`, "--exit-unit": `${unit}px` } as CSSProperties}
    >
      {/* 半幅墨色跟随旧槽，边角向内偏移。裁切由棋盘负责，两翼照常可用。 */}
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
        style={
          {
            left: x,
            top: y,
            "--exit-direction": direction,
            "--exit-start": `${offsetX(20)}px, ${offsetY(0)}px`,
            "--exit-end": `${offsetX(56)}px, ${offsetY(6)}px`,
          } as CSSProperties
        }
      >
        <div
          className="fx-bankruptcy-mark"
          style={{ flexDirection: direction === 1 ? "row" : "row-reverse" }}
        >
          <PawnFace player={event} />
          <span className="fx-bankruptcy-verdict">破产</span>
        </div>
      </div>
      {event.capitalIndex !== null && (
        <FallingFlag
          capital={centers[event.capitalIndex]}
          city={cities[event.capitalIndex]}
          departingHere={event.pawn.tileIndex === event.capitalIndex}
          fallMs={fallMs}
          view={view}
        />
      )}
      {seals}
    </div>
  );
}
