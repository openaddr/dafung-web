// 组件收口：资源入口使用 Base UI Button，珍宝和名将沿用 PileModal。
import { Button } from "@base-ui/react/button";
import { memo, useState } from "react";
import { HERO_CAPACITY } from "@dafung/core/engine/constants";
import type { SnapshotPlayer } from "@app/store/gameStore";
import type { HeroDismissalControls } from "./HeroInspectionModal";
import { PileModal, type PileModalKind } from "./PileModal";
import { TESTIDS } from "./testids";

interface PileButtonsProps {
  inert: boolean;
  player: SnapshotPlayer;
  rackVisible: boolean;
  breathe: boolean;
  onToggleRack: () => void;
  dismissal: HeroDismissalControls;
}

export const PileButtons = memo(function PileButtons({
  inert,
  player,
  rackVisible,
  breathe,
  onToggleRack,
  dismissal,
}: PileButtonsProps) {
  const [pileModal, setPileModal] = useState<PileModalKind | null>(null);
  const handCount = player.jinnangHandCount;
  const treasureCount = player.treasures.length;
  const heroCount = player.heroes.length;

  return (
    <>
      <div
        className="pilebtns"
        data-testid={TESTIDS.pileButtons}
        role="group"
        aria-label="我的资源"
        inert={inert}
      >
        <Button
          type="button"
          data-testid={TESTIDS.jinnangToggle}
          aria-label={`${rackVisible ? "收起" : "显示"}锦囊手牌，${handCount} 张`}
          aria-pressed={rackVisible}
          onClick={onToggleRack}
          className={"gbtn" + (breathe ? " breathe" : "")}
        >
          锦囊
          {handCount > 0 && (
            <span className="cnt" aria-hidden>
              {handCount}
            </span>
          )}
        </Button>
        <Button
          type="button"
          data-testid={TESTIDS.pileTreasures}
          aria-label={`珍宝 ${treasureCount}`}
          aria-haspopup="dialog"
          aria-expanded={pileModal === "treasures"}
          onClick={() => setPileModal("treasures")}
          className="gbtn"
        >
          珍宝
          {treasureCount > 0 && (
            <span className="cnt" aria-hidden>
              {treasureCount}
            </span>
          )}
        </Button>
        <Button
          type="button"
          data-testid={TESTIDS.pileHeroes}
          aria-label={`名将 ${heroCount}/${HERO_CAPACITY}`}
          aria-haspopup="dialog"
          aria-expanded={pileModal === "heroes"}
          onClick={() => setPileModal("heroes")}
          className="gbtn"
        >
          名将
          {heroCount > 0 && (
            <span className="cnt" aria-hidden>
              {heroCount}/{HERO_CAPACITY}
            </span>
          )}
        </Button>
      </div>
      {pileModal !== null && (
        <PileModal
          kind={pileModal}
          player={player}
          dismissal={dismissal}
          onClose={() => setPileModal(null)}
        />
      )}
    </>
  );
});
