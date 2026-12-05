// 组件收口：候选列表与换技共用触屏底件，卷轴收起与确认沿用 BannerShell。
import type {
  SeatIntent,
  RoundSkillDraftInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import { BannerButton, BannerShell } from "./BannerShell";
import { SkillCandidateList } from "./SkillCandidateList";

export function RoundSkillDraftScroll({
  view,
  interactive,
  onIntent,
}: {
  view: RoundSkillDraftInteractionView;
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}) {
  return (
    <BannerShell
      title="轮首选技"
      footer={
        <BannerButton
          primary
          disabled={!interactive || view.selectedSkillId === null}
          onClick={() => onIntent({ type: "confirm" })}
        >
          确认习得
        </BannerButton>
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
