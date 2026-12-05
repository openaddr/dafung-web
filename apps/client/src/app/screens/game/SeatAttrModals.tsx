// 组件收口:诸侯详情的技能和珍宝正文，卡面从现役藏品复用，选中走 Base UI Button。
import { Button } from "@base-ui/react/button";
import { SealEmpty } from "@app/screens/shared/ArtifactEmpty";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { SkillResourcePanel } from "./SkillResourcePanel";
import { TESTIDS } from "./testids";

type Treasure = WarlordDetails["treasures"][number];

export function SeatSkills({
  heldSkills,
  round,
}: {
  heldSkills: WarlordDetails["heldSkills"];
  round: number;
}) {
  return (
    <div data-testid={TESTIDS.seatSkills}>
      <SkillResourcePanel heldSkills={heldSkills} round={round} readOnly />
    </div>
  );
}

export function SeatTreasures({
  treasures,
  selected,
  onSelect,
}: {
  treasures: readonly Treasure[];
  selected: Treasure | undefined;
  onSelect: (name: string) => void;
}) {
  const groups = new Map<string, { treasure: Treasure; count: number }>();
  for (const treasure of treasures) {
    const group = groups.get(treasure.name);
    if (group === undefined) groups.set(treasure.name, { treasure, count: 1 });
    else group.count++;
  }
  return (
    <div data-testid={TESTIDS.seatGemModal}>
      {selected === undefined ? (
        <div className="zl-empty">
          <SealEmpty char="宝" note="库中尚空" title="暂无珍宝" />
        </div>
      ) : (
        <div className="zl-asset-shelf">
          {[...groups.values()].map(({ treasure, count }) => (
            <Button
              key={treasure.name}
              type="button"
              className="zl-treasure"
              aria-label={`查看${treasure.name}，${count} 件`}
              aria-pressed={treasure.name === selected.name}
              onClick={() => onSelect(treasure.name)}
            >
              <TreasureCardFace treasure={treasure} quantity={count} />
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
