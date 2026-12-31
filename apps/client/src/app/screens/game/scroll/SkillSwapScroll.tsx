// 组件收口：替换技能沿用 BannerShell 和候选技能卡，双栏共用一步确认。
import { useRef, useState } from "react";
import { heldSkillCardState } from "@app/components/card/held-skill-card-state";
import type { HeldSkill } from "@dafung/core/engine/held-skills";
import { skillById } from "@dafung/core/engine/skills";
import type { SkillSwapInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { SeatAction } from "@app/store/gameStore";
import type { DecisionReceipt } from "../decision-status";
import { TargetActionButton } from "../TargetActionButton";
import { BannerShell } from "./BannerShell";
import { SkillCandidateCards } from "./SkillCandidateCards";

export function SkillSwapScroll({
  view,
  round,
  heldSkills,
  interactive,
  receipt,
  onIntent,
}: {
  view: SkillSwapInteractionView;
  round: number;
  heldSkills: readonly HeldSkill[];
  interactive: boolean;
  receipt: DecisionReceipt;
  onIntent: SeatAction;
}) {
  // 座位协议先选新技能，再选要换下的一项。左栏先点时只在本次抉择内比较。
  const [heldPreviewId, setHeldPreviewId] = useState<string | null>(null);
  const lastSide = useRef<"held" | "new">("held");
  const { newSkillId, oldSkillId } = view;
  const heldId = newSkillId === null ? heldPreviewId : oldSkillId;
  const selectHeld = (skillId: string) => {
    lastSide.current = "held";
    if (newSkillId === null) setHeldPreviewId(heldId === skillId ? null : skillId);
    else onIntent({ type: "selectSkillToReplace", skillId });
  };
  const selectNew = (skillId: string) => {
    lastSide.current = "new";
    if (newSkillId === skillId) {
      // 协议的返回清空两项，单独撤销右栏时把左栏留在原处。
      if (onIntent({ type: "back" }).status === "draft") setHeldPreviewId(oldSkillId);
      return;
    }
    const result = onIntent({ type: "selectSkillSwapCandidate", skillId });
    if (result.status === "draft" && heldPreviewId !== null) {
      onIntent({ type: "selectSkillToReplace", skillId: heldPreviewId });
      setHeldPreviewId(null);
    }
  };
  const back = () => {
    if (newSkillId !== null && (heldId === null || lastSide.current === "new"))
      selectNew(newSkillId);
    else if (heldId !== null) selectHeld(heldId);
  };

  const pair = oldSkillId !== null && newSkillId !== null ? `${oldSkillId}:${newSkillId}` : null;
  return (
    <BannerShell
      receipt={receipt}
      title="随机应变"
      onBack={interactive && (heldId !== null || newSkillId !== null) ? back : undefined}
      className="skill-swap-scroll"
      headingAside={<span className="skill-swap-cost">锦囊已消耗</span>}
      summary={
        <div className="skill-swap-headings">
          <h3>已有技能</h3>
          <h3>新技能</h3>
          {pair && (
            <svg className="skill-swap-heading-arrow" key={pair} viewBox="0 0 32 20" aria-hidden>
              <path d="M1 10 8 3 15 10 8 17Z" fill="var(--color-gold-bright)" />
              <path d="M13 8H21L17 1 31 10 17 19 21 12H13Z" fill="var(--color-pawn-picked-ring)" />
            </svg>
          )}
        </div>
      }
      footer={
        <div className="skill-swap-actions match-card-action-buttons">
          <span className="skill-swap-preview" role="status">
            {oldSkillId !== null && newSkillId !== null && (
              <>
                {skillById(oldSkillId).name} → <span key={pair}>{skillById(newSkillId).name}</span>
              </>
            )}
          </span>
          <TargetActionButton
            disabled={!interactive}
            onClick={() => onIntent({ type: "keepSkills" })}
          >
            不替换
          </TargetActionButton>
          <TargetActionButton
            variant="commit"
            disabled={!interactive || !view.canConfirm}
            onClick={() => onIntent({ type: "confirm" })}
          >
            确认替换
          </TargetActionButton>
        </div>
      }
    >
      <div className="skill-swap-comparison" data-paired={pair !== null || undefined}>
        <div>
          <SkillCandidateCards
            label="已有技能"
            cards={heldSkills.map((held) => heldSkillCardState(held, round))}
            selectedSkillId={heldId}
            interactive={interactive}
            onSelect={selectHeld}
          />
        </div>
        <div>
          <SkillCandidateCards
            label="新技能"
            cards={view.candidates.map(({ id }) => ({ skill: skillById(id) }))}
            selectedSkillId={newSkillId}
            interactive={interactive}
            onSelect={selectNew}
          />
        </div>
      </div>
    </BannerShell>
  );
}
