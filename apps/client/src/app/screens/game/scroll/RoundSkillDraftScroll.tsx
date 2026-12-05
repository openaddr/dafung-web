// 组件收口：候选列表与换技共用触屏底件，卷轴收起与确认沿用 BannerShell。
import type {
  SeatIntent,
  RoundSkillDraftInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import { HELD_SKILL_LIMIT, type HeldSkill } from "@dafung/core/engine/held-skills";
import { skillById } from "@dafung/core/engine/skills";
import { BannerButton, BannerShell } from "./BannerShell";
import { SkillCandidateList } from "./SkillCandidateList";

export function RoundSkillDraftScroll({
  view,
  round,
  heldSkills,
  interactive,
  onIntent,
}: {
  view: RoundSkillDraftInteractionView;
  round: number;
  heldSkills: readonly HeldSkill[];
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}) {
  return (
    <BannerShell
      title="轮首选技"
      className="skill-draft-scroll"
      headingAside={<span className="skill-draft-round">第 {round} 轮</span>}
      summary={
        <div className="skill-draft-held">
          <span>
            已持有 {heldSkills.length}/{HELD_SKILL_LIMIT}
          </span>
          {heldSkills.length > 0 && (
            <span>{heldSkills.map(({ skillId }) => skillById(skillId).name).join("、")}</span>
          )}
        </div>
      }
      footer={
        <div className="skill-decision-actions">
          <span>全席确认后习得</span>
          <BannerButton
            primary
            disabled={!interactive || view.selectedSkillId === null}
            onClick={() => onIntent({ type: "confirm" })}
          >
            确认习得
          </BannerButton>
        </div>
      }
    >
      <SkillCandidateList
        candidates={view.candidates}
        selectedSkillId={view.selectedSkillId}
        interactive={interactive}
        onSelect={(skillId) => onIntent({ type: "selectRoundSkill", skillId })}
      />
    </BannerShell>
  );
}
