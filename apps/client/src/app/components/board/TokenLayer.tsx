// 组件收口：棋子是器物。点选沿用 Base UI Button，同城选席沿用 Popover。
import { Button } from "@base-ui/react/button";
import { Popover } from "@base-ui/react/popover";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Motion, playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { cardSourceSeat, useFxStore } from "@app/fx/fxStore";
import { marchRoad } from "@app/fx/effect-viewport";
import { MARCH } from "@app/fx/timings";
import { alignMarchLayout, marchStartTile } from "@app/fx/useMarch";
import { TESTIDS } from "@app/screens/game/testids";
import { BoardHost } from "./boardHost";
import { BOARD_TOUCH_SIZE, type BoardLayout, type CityCenters } from "./board-viewport";
import { BoardCapitalFlags } from "./CapitalFlag";
import { CITY_PLAQUE } from "./city-plaque-geometry";
import { TILE_SCALE, type CityScene } from "./city-scene";
import { pawnColumns } from "./pawn-geometry";
import { computeTokenSlots, pawnDiameter, type TokenSlot } from "./tokenSlots";
import type { BoardPlayer } from "./BoardView";
import "./pawn-action.css";

export interface PawnTargets {
  scope: string;
  available: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  locked: boolean;
  onPick: (playerId: string) => void;
}

interface TokenLayerProps {
  centers: CityCenters;
  cities: readonly CityScene[];
  players: BoardPlayer[];
  setupUnselected: boolean;
  skipTokenIds?: ReadonlySet<string>;
  action?: PawnAction;
  previewPawns?: ReadonlySet<string>;
  projection?: BoardLayout["projection"];
  focusedId?: string;
  activeId?: string;
  onTileClick?: (index: number) => void;
}

export function PawnFace({ player }: { player: Pick<BoardPlayer, "guohao" | "colorIndex"> }) {
  const { fill, ink } = playerSealPaint(player.colorIndex);
  return (
    <span
      className="bv-pawn-disc"
      data-name-length={player.guohao.length > 1 ? "long" : undefined}
      style={{ "--pawn-fill": rgba(fill), "--pawn-ink": rgba(ink) } as CSSProperties}
      aria-hidden="true"
    >
      {player.guohao}
    </span>
  );
}

function distanceSquaredToCenter(
  { left, top, width, height }: DOMRect,
  x: number,
  y: number,
): number {
  return (x - left - width / 2) ** 2 + (y - top - height / 2) ** 2;
}

/** 换向重排期间触区短暂相交时，取中心离触点最近的一枚。 */
function pawnTargetOfClick(event: MouseEvent<HTMLButtonElement>, playerId: string): string {
  if (event.detail === 0) return playerId;
  const { currentTarget: button, clientX: x, clientY: y } = event;
  let selected = button.parentElement!;
  let nearest = distanceSquaredToCenter(button.getBoundingClientRect(), x, y);
  for (const other of selected.parentElement!.querySelectorAll<HTMLButtonElement>(
    ".bv-token-target",
  )) {
    if (other === button || other.disabled) continue;
    const bounds = other.getBoundingClientRect();
    const { left, top, right, bottom } = bounds;
    if (x < left || x > right || y < top || y > bottom) continue;
    const distance = distanceSquaredToCenter(bounds, x, y);
    if (distance < nearest) {
      selected = other.parentElement!;
      nearest = distance;
    }
  }
  const target = selected.dataset.tokenPlayer;
  if (target === undefined) throw new Error("目标棋子缺少玩家标识");
  return target;
}

/** 与棋子同一时间轴。即使主线程跨过多个城格，两城也分别在自己的离城拍亮牌背。 */
function MarchDraw({
  center,
  count,
  startTime,
}: {
  center: CityCenters[number];
  count: number;
  startTime?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const animation = ref.current!.animate(
      [
        { opacity: 0, transform: "translateY(12%)", easing: Motion.ease.out },
        { offset: 0.15, opacity: 1 },
        { offset: 0.8, opacity: 1, easing: Motion.ease.out },
        { opacity: 0, transform: "translateY(-19%)" },
      ],
      { duration: MARCH.drawMs, fill: "both" },
    );
    if (startTime !== undefined) animation.startTime = startTime;
    return () => {
      animation.finish();
      animation.cancel();
    };
  }, [startTime]);
  return (
    <span
      ref={ref}
      className="bv-march-draw"
      aria-hidden="true"
      data-march-start={startTime}
      style={{ left: center.x, top: center.y }}
    >
      +{count}
    </span>
  );
}

/** 沿途只在实际离城时露牌背，落定后只留起点与最后一段。 */
function MarchMarks({ centers }: { centers: CityCenters }) {
  const readout = useFxStore((s) => s.marchReadout ?? s.marchArrival);
  if (readout === null) return null;
  const origin = centers[readout.origin];
  const roads =
    readout.stage === "arrived" || readout.stage === "restored"
      ? [marchRoad(readout.lastRoad.map((tile) => centers[tile]))]
      : readout.approach.map((to, index, points) =>
          marchRoad([index === 0 ? origin : centers[points[index - 1]], centers[to]]),
        );
  const timeline = readout.stage === "moving" ? readout.timeline : undefined;
  const draw =
    readout.stage === "moving" && !timeline
      ? readout.departureDraw
      : readout.stage === "arrived" && readout.cards > 0 && !readout.aligned
        ? { at: readout.lastRoad[1], count: readout.cards }
        : undefined;
  return (
    <>
      {roads.map(({ d, style }, index) => (
        <svg
          key={index}
          aria-hidden="true"
          className="bv-fx-svg bv-march-road"
          data-traversed={readout.stage === "moving" || index < roads.length - 1 || undefined}
          style={style}
        >
          <path className="road-flow-halo" d={d} />
          <path className="road-flow" d={d} />
        </svg>
      ))}
      <span
        className="bv-march-origin"
        style={{ left: origin.x, top: origin.y }}
        aria-hidden="true"
      />
      {timeline &&
        timeline.stops.map(({ at, tileIndex, draw }) =>
          draw === undefined ? null : (
            <MarchDraw
              key={at}
              center={centers[tileIndex]}
              count={draw}
              startTime={timeline.startTime + at}
            />
          ),
        )}
      {draw !== undefined && (
        <MarchDraw key={draw.at} center={centers[draw.at]} count={draw.count} />
      )}
    </>
  );
}

/** 圆棋不动，扩大的热区往格内收，不能伸进邻城。 */
function pawnTouch(
  projection: BoardLayout["projection"] | undefined,
  tile: number,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  if (!projection) return { left: x, top: y };
  const box = projection.targets[tile];
  const minimum = BOARD_TOUCH_SIZE / projection.viewport.scale;
  const rx = Math.max(minimum, width) / 2;
  const ry = Math.max(minimum, height) / 2;
  const plaqueTop = box.y + box.height / 2 + CITY_PLAQUE.y * TILE_SCALE;
  return {
    left: Math.max(box.x + rx, Math.min(x, box.x + box.width - rx)),
    top: Math.max(box.y + ry, Math.min(y, plaqueTop - ry)),
  };
}

const Token = memo(function Token({
  centers,
  player,
  x,
  y,
  opacity,
  marching,
  groupSize,
  active,
  projection,
  grouped,
  targets,
  picked,
  onBrowse,
  focused,
  playingCard,
  lifted,
  yielding,
  ring,
}: {
  centers: CityCenters;
  projection?: BoardLayout["projection"];
  grouped: boolean;
  targets?: PawnTargets;
  picked: boolean;
  onBrowse?: (player: BoardPlayer) => void;
  focused: boolean;
  playingCard: boolean;
  lifted: boolean;
  yielding: boolean;
  ring: "inspection" | "arrived" | "restored" | null;
} & TokenSlot) {
  const token = useRef<HTMLDivElement>(null);
  const transform = `translate(${x}px, ${y}px)`;
  useLayoutEffect(() => {
    // 行军期间由会话接管 transform。交还时 React 必须重新写入槽位，即使绕一圈回到原点。
    alignMarchLayout(player.id, token.current!, centers, marching ? transform : undefined);
  }, [player.id, centers, marching, transform]);
  const available = targets?.available.has(player.id) === true;
  const diameter = pawnDiameter(lifted ? 1 : groupSize);
  // 在途棋的触区随国号位移。副本可能早已到达，不能按批末的城格边界夹住它。
  const hit =
    targets &&
    (marching
      ? { left: x, top: y }
      : !grouped &&
        groupSize === 1 &&
        opacity === 1 &&
        pawnTouch(projection, player.position, x, y, diameter, diameter));
  return (
    <div
      ref={token}
      className={marching ? "bv-token bv-token-marching" : "bv-token"}
      data-token-player={player.id}
      data-card-source={playingCard || undefined}
      data-march-lifted={lifted || undefined}
      data-march-yielding={yielding || undefined}
      data-march-stop={ring ?? undefined}
      data-pawn-tile={marching || opacity === 0 ? undefined : player.position}
      data-pawn-together={(groupSize > 1 && !lifted) || undefined}
      data-pawn-active={active || undefined}
      data-pawn-focused={focused || undefined}
      data-pawn-available={(available && !picked) || undefined}
      data-pawn-picked={picked || undefined}
      data-pawn-unavailable={(targets !== undefined && !available && !picked) || undefined}
      style={
        {
          "--pawn-diameter": lifted
            ? `max(${diameter}px, calc(24px / var(--bv-world-scale)))`
            : `${diameter}px`,
          transform: marching ? undefined : transform,
          opacity,
        } as CSSProperties
      }
    >
      <div className="bv-pawn" aria-hidden="true">
        <PawnFace player={player} />
        {lifted && <span className="bv-token-ring-rotor" />}
        {ring !== null && (
          <svg className="bv-march-ring">
            {["ink", "gold"].map((stroke) => (
              <circle
                key={stroke}
                cx="50%"
                cy="50%"
                pathLength="100"
                style={{ animationDuration: `${MARCH.closeMs}ms` }}
              />
            ))}
          </svg>
        )}
      </div>
      {hit && (
        <Button
          type="button"
          className="bv-token-target"
          data-testid={TESTIDS.pawnTarget(player.id)}
          style={{ left: hit.left - x, top: hit.top - y }}
          disabled={targets.locked || !available}
          aria-label={`${picked ? "取消指定" : "指定"} ${player.guohao} 为目标`}
          aria-pressed={picked}
          onClick={(event) => targets.onPick(pawnTargetOfClick(event, player.id))}
        />
      )}
      {marching && onBrowse && (
        <Button
          type="button"
          className="bv-token-target"
          aria-label={`${focused ? "查看玩家详情" : "沙盘定位"} · ${player.guohao}`}
          aria-haspopup={focused ? "dialog" : undefined}
          onClick={() => onBrowse(player)}
        />
      )}
    </div>
  );
});

export type PawnAction =
  | PawnTargets
  | { onBrowse: (player: BoardPlayer) => void; focusedId?: string };

/** 以沙盘右缘为锚，将国号送进右翼。换向时随沙盘走，不翻回城格上方。 */
export function BoardPicker({ children }: { children: ReactNode }) {
  return (
    <Popover.Portal>
      <Popover.Positioner
        className="bv-pawn-picker-positioner"
        anchor={() => document.getElementById("board")!}
        side="right"
        sideOffset={8}
        collisionPadding={0}
        collisionAvoidance={{ side: "none", align: "none" }}
      >
        {children}
      </Popover.Positioner>
    </Popover.Portal>
  );
}

/** 同城入口与极窄沙盘的合并入口共用国号按钮，均不拥有草选。 */
export function PawnChoices({
  players,
  action,
  activeId,
  onClose,
}: {
  players: BoardPlayer[];
  action: PawnAction;
  activeId?: string;
  onClose: () => void;
}) {
  const targeting = "available" in action;
  const locked = targeting && action.locked;
  const buttons = players.map((player) => {
    const selected = targeting ? action.selected.has(player.id) : action.focusedId === player.id;
    const disabled = targeting && !action.available.has(player.id);
    return (
      <Button
        type="button"
        className="bv-pawn-picker-button"
        key={player.id}
        data-testid={targeting ? TESTIDS.pawnTarget(player.id) : undefined}
        aria-current={player.id === activeId || undefined}
        aria-pressed={selected}
        aria-label={
          targeting
            ? `${selected ? "取消指定" : "指定"} ${player.guohao} 为目标`
            : `${selected ? "查看玩家详情" : "沙盘定位"} · ${player.guohao}`
        }
        aria-haspopup={!targeting && selected ? "dialog" : undefined}
        disabled={disabled || locked}
        onClick={() => {
          onClose();
          if (targeting) action.onPick(player.id);
          else action.onBrowse(player);
        }}
      >
        <PawnFace player={player} />
      </Button>
    );
  });
  return (
    <div
      className="bv-pawn-choices"
      style={{ "--pawn-columns": pawnColumns(players.length) } as CSSProperties}
    >
      {buttons}
    </div>
  );
}

function PawnGroup({
  slots,
  action,
  city,
  onTileClick,
  projection,
}: {
  projection?: BoardLayout["projection"];
  slots: readonly TokenSlot[];
  action: PawnAction;
  city: CityScene;
  onTileClick?: (index: number) => void;
}) {
  const targeting = "available" in action;
  const locked = targeting && action.locked;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (locked) setOpen(false);
  }, [locked]);
  useDialogStackSlot(open, false, () => setOpen(false));

  const xs = slots.map(({ x }) => x);
  const ys = slots.map(({ y }) => y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const diameter = pawnDiameter(slots[0].groupSize);
  return (
    <Popover.Root open={open && !locked} onOpenChange={setOpen}>
      <Popover.Trigger
        className="bv-pawn-group-trigger"
        aria-label={`${targeting ? "选择" : "查看"}同城的 ${slots.length} 位玩家`}
        aria-description={`${city.tile.name}，${slots.map(({ player }) => player.guohao).join("、")}`}
        disabled={locked}
        style={
          {
            ...pawnTouch(
              projection,
              city.tile.index,
              (left + right) / 2,
              (top + bottom) / 2,
              right - left + diameter,
              bottom - top + diameter,
            ),
            "--pawn-group-width": `${right - left + diameter}px`,
            "--pawn-group-height": `${bottom - top + diameter}px`,
          } as CSSProperties
        }
      />
      <BoardPicker>
        <Popover.Popup
          className="bv-pawn-picker"
          aria-label="同城玩家"
          aria-description={city.tile.name}
        >
          <PawnChoices
            players={slots.map((s) => s.player)}
            activeId={slots.find((s) => s.active)?.player.id}
            action={action}
            onClose={() => setOpen(false)}
          />
          {!targeting && onTileClick && (
            <Button
              className="bv-pawn-picker-city"
              onClick={() => {
                setOpen(false);
                onTileClick(city.tile.index);
              }}
            >
              {city.tile.name}
            </Button>
          )}
        </Popover.Popup>
      </BoardPicker>
    </Popover.Root>
  );
}

export const TokenLayer = memo(function TokenLayer({
  centers,
  cities,
  players,
  setupUnselected,
  skipTokenIds,
  action,
  previewPawns,
  projection,
  focusedId,
  activeId,
  onTileClick,
}: TokenLayerProps) {
  // 行军保留 #bv-tokens 与 data-token-player 接管口，声明式坐标沿用行军当前段锚点。
  const slots = computeTokenSlots(centers, players, { setupUnselected, skipTokenIds, activeId });
  const cardSource = useFxStore(cardSourceSeat);
  const moving = useFxStore(({ marchReadout }) =>
    marchReadout?.stage === "moving" ? marchReadout.seat : null,
  );
  const source = moving === null ? undefined : marchStartTile(players[moving].id);
  const stop = useFxStore(({ marchReadout, marchArrival }) =>
    marchReadout?.stage === "inspection" ? marchReadout : marchArrival,
  );
  const ring =
    stop === null ? null : stop.stage === "arrived" && stop.aligned ? "restored" : stop.stage;
  const crowded = new Map<number, TokenSlot[]>();
  const targets = action && "available" in action ? action : undefined;
  const grouped = (tile: number) =>
    Boolean(onTileClick && projection?.groups.some((group) => group.tiles.includes(tile)));
  if (action !== undefined) {
    for (const slot of slots) {
      if (slot.groupSize === 1 || slot.marching || grouped(slot.player.position)) continue;
      const group = crowded.get(slot.player.position);
      if (group === undefined) crowded.set(slot.player.position, [slot]);
      else group.push(slot);
    }
  }

  return (
    <BoardHost id="bv-tokens" decorative={action === undefined}>
      <BoardCapitalFlags centers={centers} cities={cities} />
      <MarchMarks centers={centers} />
      {slots.map((slot) => (
        <Token
          key={slot.player.id}
          centers={centers}
          {...slot}
          projection={projection}
          grouped={grouped(slot.player.position)}
          targets={targets}
          picked={(targets?.selected ?? previewPawns)?.has(slot.player.id) === true}
          onBrowse={action && "onBrowse" in action ? action.onBrowse : undefined}
          focused={slot.player.id === focusedId}
          playingCard={cardSource !== null && slot.player.id === players[cardSource].id}
          lifted={slot.marching && moving !== null && slot.player.id === players[moving].id}
          yielding={!slot.marching && slot.player.position === source}
          ring={
            stop !== null &&
            slot.player.id === players[stop.seat].id &&
            (!slot.marching || marchStartTile(slot.player.id) === stop.tileIndex)
              ? ring
              : null
          }
        />
      ))}
      {action !== undefined &&
        [...crowded].map(([tile, group]) => (
          <PawnGroup
            key={`${targets ? targets.scope : "browse"}:${tile}`}
            slots={group}
            projection={projection}
            action={action}
            city={cities[tile]}
            onTileClick={onTileClick}
          />
        ))}
    </BoardHost>
  );
});
