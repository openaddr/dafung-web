import { useState } from "react";
import { Button } from "@base-ui/react/button";
import { Popover } from "@base-ui/react/popover";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import type { CityTargetGroup } from "./board-viewport";
import { cityAccessibleDescription, type CityScene } from "./city-scene";
import { PawnChoices, type PawnAction } from "./TokenLayer";
import type { BoardPlayer } from "./BoardView";

/** 只在极窄或极矮的沙盘合并相邻入口。仍由上层同一个点城意图决定查阅或草选。 */
export function CityGroupPicker({
  group,
  cities,
  onTileClick,
  players,
  action,
}: {
  group: CityTargetGroup;
  cities: readonly CityScene[];
  onTileClick: (index: number) => void;
  players: BoardPlayer[];
  action?: PawnAction;
}) {
  const { tiles, ...bounds } = group;
  const [open, setOpen] = useState(false);
  useDialogStackSlot(open, false, () => setOpen(false));
  const members = tiles
    .map((index) => cities[index])
    .sort((a, b) => a.tile.position.y - b.tile.position.y || a.tile.position.x - b.tile.position.x);
  const label = members.map((city) => city.tile.name).join("、");
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className="bv-city-group"
        aria-label={label}
        style={bounds}
        aria-description={
          action && players.length ? players.map((p) => p.guohao).join("、") : undefined
        }
      />
      <Popover.Portal>
        <Popover.Positioner className="bv-pawn-picker-positioner" sideOffset={5}>
          <Popover.Popup className="bv-city-picker" aria-label={label} initialFocus={false}>
            {action && players.length > 0 && (
              <div className="bv-pawn-choices">
                <PawnChoices players={players} action={action} onClose={() => setOpen(false)} />
              </div>
            )}
            {members.map((city) => (
              <Button
                key={city.tile.index}
                aria-description={cityAccessibleDescription(city)}
                aria-pressed={city.state.isCityTarget ? city.state.isCityPicked : undefined}
                onClick={() => {
                  setOpen(false);
                  onTileClick(city.tile.index);
                }}
              >
                {city.tile.name}
              </Button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
