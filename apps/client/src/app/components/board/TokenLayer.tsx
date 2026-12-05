// 组件收口：棋子是器物。点选沿用 Base UI Button，同城选席沿用 Popover。
import { Button } from "@base-ui/react/button";
import { Popover } from "@base-ui/react/popover";
import { memo, useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import type { Board } from "@dafung/core/engine/board";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { TESTIDS } from "@app/screens/game/testids";
import { BoardHost } from "./boardHost";
import { computeTokenSlots, pawnDiameter, type TokenSlot } from "./tokenSlots";
import type { BoardPlayer } from "./BoardView";

export interface PawnTargets {
  scope: string;
  available: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  locked: boolean;
  onPick: (playerId: string) => void;
}

interface TokenLayerProps {
  board: Board;
  players: BoardPlayer[];
  setupUnselected: boolean;
  skipTokenIds?: ReadonlySet<string>;
  targets?: PawnTargets;
  focusedId?: string;
  svgRef: React.RefObject<SVGSVGElement | null>;
}

function PawnFace({ player }: { player: BoardPlayer }) {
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

function targetRingDistance(pawn: HTMLElement, x: number, y: number): number {
  const ring = pawn.querySelector(".bv-token-target-ring");
  if (ring === null) throw new Error("目标棋子缺少候选光圈");
  const { left, top, width, height } = ring.getBoundingClientRect();
  return (x - left - width / 2) ** 2 + (y - top - height / 2) ** 2;
}

/** 两个独立棋子的触区相交时，取最近的棋子；成群的棋子共用入口。 */
function pawnTargetOfClick(event: MouseEvent<HTMLButtonElement>, playerId: string): string {
  if (event.detail === 0) return playerId;
  const { currentTarget: button, clientX: x, clientY: y } = event;
  let selected = button.parentElement!;
  let nearest = targetRingDistance(selected, x, y);
  for (const other of selected.parentElement!.querySelectorAll<HTMLButtonElement>(
    ".bv-token-target",
  )) {
    if (other === button || other.disabled) continue;
    const { left, top, right, bottom } = other.getBoundingClientRect();
    if (x < left || x > right || y < top || y > bottom) continue;
    const candidate = other.parentElement!;
    const distance = targetRingDistance(candidate, x, y);
    if (distance < nearest) {
      selected = candidate;
      nearest = distance;
    }
  }
  const target = selected.dataset.tokenPlayer;
  if (target === undefined) throw new Error("目标棋子缺少玩家标识");
  return target;
}

const Token = memo(function Token({
  slot,
  targets,
  focused,
}: {
  slot: TokenSlot;
  targets?: PawnTargets;
  focused: boolean;
}) {
  const { player, x, y, opacity, marching, crowded } = slot;
  const available = targets?.available.has(player.id) === true;
  const picked = targets?.selected.has(player.id) === true;
  const diameter = pawnDiameter(crowded);
  return (
    <div
      className={marching ? "bv-token bv-token-marching" : "bv-token"}
      data-token-player={player.id}
      data-pawn-tile={marching || opacity === 0 ? undefined : player.position}
      data-pawn-focused={focused || undefined}
      data-pawn-picked={picked || undefined}
      data-pawn-unavailable={(targets !== undefined && !available && !picked) || undefined}
      style={
        {
          "--pawn-diameter": `${diameter}px`,
          transform: `translate(${x}px, ${y}px)`,
          opacity,
        } as CSSProperties
      }
    >
      <div className="bv-pawn" aria-hidden="true">
        <PawnFace player={player} />
        {(available || picked) && (
          <span className="bv-token-target-ring" data-testid={TESTIDS.pawnTargetRing(player.id)} />
        )}
        {marching && <span className="bv-token-ring-rotor" />}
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
  board,
  players,
  setupUnselected,
  skipTokenIds,
  targets,
  focusedId,
  svgRef,
}: TokenLayerProps) {
  // 行军保留 #bv-tokens 与 data-token-player 接管口，声明式坐标沿用行军当前段锚点。
  const slots = computeTokenSlots(board, players, { setupUnselected, skipTokenIds });
  const crowded = new Map<number, TokenSlot[]>();
  if (targets !== undefined) {
    for (const slot of slots) {
      if (!slot.crowded) continue;
      const group = crowded.get(slot.player.position);
      if (group === undefined) crowded.set(slot.player.position, [slot]);
      else group.push(slot);
    }
  }

  return (
    <BoardHost id="bv-tokens" svgRef={svgRef} decorative={targets === undefined}>
      {slots.map((slot) => (
        <Token
          key={slot.player.id}
          slot={slot}
          targets={targets}
          focused={slot.player.id === focusedId}
        />
      ))}
      {targets !== undefined &&
        [...crowded].map(([tile, group]) => (
          <PawnGroup key={`${targets.scope}:${tile}`} slots={group} targets={targets} />
        ))}
    </BoardHost>
  );
});
