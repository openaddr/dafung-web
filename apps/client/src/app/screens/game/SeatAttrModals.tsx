// 组件收口:诸侯详情的名将和珍宝正文，卡面从现役藏品复用，选中走 Base UI Button。
import { Button } from "@base-ui/react/button";
import { SealEmpty } from "@app/screens/shared/ArtifactEmpty";
import { skillById } from "@dafung/core/engine/skills";
import { isSkillBook } from "@dafung/core/engine/treasures";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { HeroResourcePanel } from "./HeroResourcePanel";
import { TESTIDS } from "./testids";

type Treasure = WarlordDetails["treasures"][number];

export function SeatHeroes({
  heroes,
  heroId,
  onSelect,
  round,
}: {
  heroes: WarlordDetails["heroes"];
  heroId: string | undefined;
  onSelect: (heroId: string) => void;
  round: number;
}) {
  return (
    <div data-testid={TESTIDS.seatHeroModal}>
      <HeroResourcePanel heroes={heroes} heroId={heroId} onSelectHero={onSelect} round={round} />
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
        <>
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
          {isSkillBook(selected) && (
            <p className="zl-treasure-effect">{skillById(selected.skillId).desc}</p>
          )}
        </>
      )}
    </div>
  );
}
