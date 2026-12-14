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
} from "react";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { cardSourceSeat, useFxStore } from "@app/fx/fxStore";
import { marchRoad } from "@app/fx/effect-viewport";
import { MARCH } from "@app/fx/timings";
import { alignMarchLayout, marchStartTile } from "@app/fx/useMarch";
import { TESTIDS } from "@app/screens/game/testids";
import { BoardHost } from "./boardHost";
import type { CityCenters } from "./board-viewport";
import { BoardCapitalFlags } from "./CapitalFlag";
import type { CityScene } from "./city-scene";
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
  targets?: PawnTargets;
  focusedId?: string;
  svgRef: React.RefObject<SVGSVGElement | null>;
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

/** 触区与棋面共用中心。独立棋子的触区重叠时，取中心离触点最近的一枚。 */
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
  const draw =
    readout.stage === "moving"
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
      {draw !== undefined && (
        <span
          key={draw.at}
          className="bv-march-draw"
          aria-hidden="true"
          style={{
            left: centers[draw.at].x,
            top: centers[draw.at].y,
            animationDuration: `${MARCH.drawMs}ms`,
          }}
        >
          +{draw.count}
        </span>
      )}
    </>
  );
}

const Token = memo(function Token({
  centers,
  slot,
  targets,
  focused,
  playingCard,
  lifted,
  yielding,
  ring,
}: {
  centers: CityCenters;
  slot: TokenSlot;
  targets?: PawnTargets;
  focused: boolean;
  playingCard: boolean;
  lifted: boolean;
  yielding: boolean;
  ring: "inspection" | "arrived" | "restored" | null;
}) {
  const { player, x, y, opacity, marching, crowded } = slot;
  const token = useRef<HTMLDivElement>(null);
  const transform = `translate(${x}px, ${y}px)`;
  useLayoutEffect(() => {
    // 行军期间由会话接管 transform。交还时 React 必须重新写入槽位，即使绕一圈回到原点。
    if (marching) token.current!.style.transform = transform;
    alignMarchLayout(player.id, token.current!, centers);
  }, [player.id, centers, marching, transform]);
  const available = targets?.available.has(player.id) === true;
  const picked = targets?.selected.has(player.id) === true;
  const diameter = pawnDiameter(crowded && !lifted);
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
      data-pawn-focused={focused || undefined}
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
      {available && !crowded && opacity === 1 && targets !== undefined && (
        <Button
          type="button"
          className="bv-token-target"
          data-testid={TESTIDS.pawnTarget(player.id)}
          disabled={targets.locked}
          aria-label={`指定 ${player.guohao} 为目标`}
          aria-pressed={picked}
          onClick={(event) => targets.onPick(pawnTargetOfClick(event, player.id))}
        />
      )}
    </div>
  );
});

function PawnGroup({ slots, targets }: { slots: readonly TokenSlot[]; targets: PawnTargets }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (targets.locked) setOpen(false);
  }, [targets.locked]);
  useDialogStackSlot(open, false, () => setOpen(false));

  const xs = slots.map(({ x }) => x);
  const ys = slots.map(({ y }) => y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const diameter = pawnDiameter(true);
  return (
    <Popover.Root open={open && !targets.locked} onOpenChange={setOpen}>
      <Popover.Trigger
        className="bv-pawn-group-trigger"
        aria-label={`选择同城的 ${slots.length} 位玩家`}
        disabled={targets.locked}
        style={
          {
            left: (left + right) / 2,
            top: (top + bottom) / 2,
            "--pawn-group-width": `${right - left + diameter}px`,
            "--pawn-group-height": `${bottom - top + diameter}px`,
          } as CSSProperties
        }
      />
      <Popover.Portal>
        <Popover.Positioner className="bv-pawn-picker-positioner" sideOffset={5}>
          <Popover.Popup className="bv-pawn-picker" aria-label="同城玩家" initialFocus={false}>
            {slots.map(({ player }) => (
              <Button
                type="button"
                className="bv-pawn-picker-button"
                key={player.id}
                data-testid={TESTIDS.pawnTarget(player.id)}
                aria-pressed={targets.selected.has(player.id)}
                aria-label={`指定 ${player.guohao} 为目标`}
                disabled={!targets.available.has(player.id)}
                onClick={() => {
                  targets.onPick(player.id);
                  setOpen(false);
                }}
              >
                <PawnFace player={player} />
              </Button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export const TokenLayer = memo(function TokenLayer({
  centers,
  cities,
  players,
  setupUnselected,
  skipTokenIds,
  targets,
  focusedId,
  svgRef,
}: TokenLayerProps) {
  // 行军保留 #bv-tokens 与 data-token-player 接管口，声明式坐标沿用行军当前段锚点。
  const slots = computeTokenSlots(centers, players, { setupUnselected, skipTokenIds });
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
  if (targets !== undefined) {
    for (const slot of slots) {
      if (!slot.crowded || slot.marching) continue;
      const group = crowded.get(slot.player.position);
      if (group === undefined) crowded.set(slot.player.position, [slot]);
      else group.push(slot);
    }
  }

  return (
    <BoardHost id="bv-tokens" svgRef={svgRef} decorative={targets === undefined}>
      <BoardCapitalFlags centers={centers} cities={cities} />
      <MarchMarks centers={centers} />
      {slots.map((slot) => (
        <Token
          key={slot.player.id}
          centers={centers}
          slot={slot}
          targets={targets}
          focused={slot.player.id === focusedId}
          playingCard={cardSource !== null && slot.player.id === players[cardSource].id}
          lifted={slot.marching && moving !== null && slot.player.id === players[moving].id}
          yielding={!slot.marching && slot.player.position === source}
          ring={
            !slot.marching && stop !== null && slot.player.id === players[stop.seat].id
              ? ring
              : null
          }
        />
      ))}
      {targets !== undefined &&
        [...crowded].map(([tile, group]) => (
          <PawnGroup key={`${targets.scope}:${tile}`} slots={group} targets={targets} />
        ))}
    </BoardHost>
  );
});
