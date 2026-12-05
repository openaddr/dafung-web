import type { SeatIntent, SkillSwapInteractionView } from "@dafung/core/protocol/seat-interaction";
import { BannerButton, BannerShell } from "./BannerShell";
import { SkillCandidateList } from "./SkillCandidateList";
import "./skill-swap-scroll.css";

export function SkillSwapScroll({
  view,
  interactive,
  onIntent,
}: {
  view: SkillSwapInteractionView;
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}) {
  return (
    <BannerShell
      title="随机应变"
      className="skill-swap-scroll"
      footer={
        <div className="skill-swap-actions">
          <BannerButton disabled={!interactive} onClick={() => onIntent({ type: "keepSkills" })}>
            不换
          </BannerButton>
          <BannerButton
            primary
            disabled={!interactive || !view.canConfirm}
            onClick={() => onIntent({ type: "confirm" })}
          >
            确认换技
          </BannerButton>
        </div>
      }
    >
      <div className="skill-swap-skills">
        <fieldset>
          <legend>选择新技能</legend>
          <SkillCandidateList
            candidates={view.candidates}
            selectedSkillId={view.newSkillId}
            interactive={interactive}
            onSelect={(skillId) => onIntent({ type: "selectSkillSwapCandidate", skillId })}
          />
        </fieldset>
        {view.newSkillId !== null && (
          <fieldset>
            <legend>选择要换下的技能</legend>
            <SkillCandidateList
              candidates={view.held}
              selectedSkillId={view.oldSkillId}
              interactive={interactive}
              onSelect={(skillId) => onIntent({ type: "selectSkillToReplace", skillId })}
            />
          </fieldset>
        )}
      </div>
    </BannerShell>
  );
}
