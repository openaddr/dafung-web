// 组件收口：资源入口使用 Base UI Button。
import { Button } from "@base-ui/react/button";
import { memo } from "react";
import { HERO_CAPACITY } from "@dafung/core/engine/constants";
import type { SnapshotPlayer } from "@app/store/gameStore";
import { TESTIDS } from "./testids";

export type ResourceTab = "jinnang" | "treasures" | "heroes";

interface PileButtonsProps {
  inert: boolean;
  player: SnapshotPlayer;
  resourceTab: ResourceTab;
  rackVisible: boolean;
  breathe: boolean;
  heroReady: boolean;
  onResourceTabChange: (tab: ResourceTab) => void;
}

export const PileButtons = memo(function PileButtons({
  inert,
  player,
  resourceTab,
  rackVisible,
  breathe,
  heroReady,
  onResourceTabChange,
}: PileButtonsProps) {
  const handShown = resourceTab === "jinnang" && rackVisible;
  const handCount = player.jinnangHandCount;
  const treasureCount = player.treasures.length;
  const heroCount = player.heroes.length;

  return (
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
        aria-label={`${handShown ? "收起" : "显示"}锦囊手牌，${handCount} 张`}
        aria-pressed={handShown}
        onClick={() => onResourceTabChange("jinnang")}
        className={"gbtn" + (breathe ? " breathe" : "")}
      >
        <span className="resource-icon resource-icon-deck" aria-hidden />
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
        aria-label={`珍宝，${treasureCount} 件`}
        aria-pressed={resourceTab === "treasures"}
        onClick={() => onResourceTabChange("treasures")}
        className="gbtn"
      >
        <span className="resource-icon resource-icon-chest" aria-hidden />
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
        data-hero-ready={heroReady}
        aria-label={`名将 ${heroCount}/${HERO_CAPACITY}`}
        aria-pressed={resourceTab === "heroes"}
        onClick={() => onResourceTabChange("heroes")}
        className="gbtn"
      >
        <span className="resource-icon resource-icon-book" aria-hidden />
        名将
        {heroCount > 0 && (
          <span className="cnt" aria-hidden>
            {heroCount}/{HERO_CAPACITY}
          </span>
        )}
      </Button>
    </div>
  );
});
