// 组件收口：右翼使用 Base UI Tabs，各签对应一页。
import { Tabs } from "@base-ui/react/tabs";
import { memo, type Ref } from "react";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { HELD_SKILL_LIMIT } from "@dafung/core/engine/held-skills";
import type { SnapshotPlayer } from "@app/store/gameStore";
import { TESTIDS } from "./testids";

export type ResourceTab = "jinnang" | "treasures" | "skills" | "broadcast";

interface PileButtonsProps {
  withBroadcast?: boolean;
  handEntry: Ref<HTMLButtonElement>;
  inert: boolean;
  player: Pick<SnapshotPlayer, "treasures" | "heldSkills" | "jinnangHandCount">;
  handReady: boolean;
  skillReady: boolean;
}

export const PileButtons = memo(function PileButtons({
  withBroadcast,
  handEntry,
  inert,
  player,
  handReady,
  skillReady,
}: PileButtonsProps) {
  const touch = useButtonTouch(inert);
  const handCount = player.jinnangHandCount;
  const treasureCount = player.treasures.length;
  const skillCount = player.heldSkills.length;
  return (
    <Tabs.List
      className="pilebtns"
      data-testid={TESTIDS.pileButtons}
      aria-label={withBroadcast ? "资源与播报" : "资源"}
      inert={inert}
    >
      <Tabs.Tab
        {...touch}
        ref={handEntry}
        value="jinnang"
        data-testid={TESTIDS.jinnangToggle}
        data-ready={handReady}
        aria-label={`锦囊手牌，${handCount} 张${handReady ? "，有可用锦囊" : ""}`}
      >
        锦囊<span aria-hidden>{handCount}</span>
      </Tabs.Tab>
      <Tabs.Tab
        {...touch}
        value="treasures"
        data-testid={TESTIDS.pileTreasures}
        aria-label={`珍宝，${treasureCount} 件`}
      >
        珍宝<span aria-hidden>{treasureCount}</span>
      </Tabs.Tab>
      <Tabs.Tab
        {...touch}
        value="skills"
        data-testid={TESTIDS.pileSkills}
        data-ready={skillReady}
        aria-label={`技能 ${skillCount}/${HELD_SKILL_LIMIT}${skillReady ? "，有可用技能" : ""}`}
      >
        技能<span aria-hidden>{skillCount}</span>
      </Tabs.Tab>
      {withBroadcast && (
        <Tabs.Tab {...touch} value="broadcast" data-testid={TESTIDS.pileBroadcast}>
          播报
        </Tabs.Tab>
      )}
    </Tabs.List>
  );
});
