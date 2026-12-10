// 组件收口:玩家详情的技能和珍宝正文，卡面从现役藏品复用，选中走 Base UI Button。
import { Button } from "@base-ui/react/button";
import { SealEmpty } from "@app/screens/shared/ArtifactEmpty";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import type { HeldTreasureGroup } from "@app/components/card/treasure-catalog";
import { SkillResourcePanel } from "./SkillResourcePanel";
import { TESTIDS } from "./testids";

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
  groups,
  selectedId,
  onSelect,
}: {
  groups: readonly HeldTreasureGroup[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <div data-testid={TESTIDS.seatGemModal}>
      {groups.length === 0 ? (
        <div className="zl-empty">
          <SealEmpty char="宝" note="库中尚空" title="暂无珍宝" />
        </div>
      ) : (
        <div className="zl-asset-shelf">
          {groups.map(({ id, treasure, quantity }) => (
            <Button
              key={id}
              type="button"
              className="zl-treasure"
              aria-label={`查看${treasure.name}，${quantity} 件`}
              aria-pressed={id === selectedId}
              onClick={() => onSelect(id)}
            >
              <TreasureCardFace treasure={treasure} quantity={quantity} />
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
