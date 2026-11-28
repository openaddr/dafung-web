// 组件收口：BannerShell 承接待决卷轴，目标用 Base UI Button，拍板复用 BannerButton。
import { Button } from "@base-ui/react/button";
import { MatchHeroCardFace } from "@app/components/card/MatchHeroCardFace";
import { skillById } from "@dafung/core/engine/skills";
import type {
  SeatIntent,
  SkillChoiceInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import { BannerButton, BannerShell } from "./scroll/BannerShell";
import { TESTIDS } from "./testids";
import "./skill-choice-banner.css";

interface SkillChoiceBannerProps {
  view: SkillChoiceInteractionView;
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}

export function SkillChoiceBanner({ view, interactive, onIntent }: SkillChoiceBannerProps) {
  const { decision, targets, canConfirm, canPass } = view;
  const { fixedTargetSeat, heroId, skillId } = decision;
  const skill = skillById(skillId);
  const fixedTarget =
    fixedTargetSeat === null ? null : decision.targets.find(({ id }) => id === fixedTargetSeat);
  if (fixedTarget === undefined)
    throw new Error(`待决技能 ${skillId} 缺少既定目标 ${fixedTargetSeat}`);

  return (
    <BannerShell
      title={skill.name}
      className="skill-choice-shell"
      testid={TESTIDS.skillChoiceBanner}
      footer={
        <div className="skill-choice-actions">
          <BannerButton
            testid={TESTIDS.skillChoiceDecline}
            disabled={!interactive || !canPass}
            onClick={() => onIntent({ type: "pass" })}
          >
            暂不发
          </BannerButton>
          <BannerButton
            primary
            testid={TESTIDS.skillChoiceConfirm}
            disabled={!interactive || !canConfirm}
            onClick={() => onIntent({ type: "confirm" })}
          >
            发动
          </BannerButton>
        </div>
      }
    >
      <div className="skill-choice-content">
        <MatchHeroCardFace heroId={heroId} size="detail" />
        <div>
          <p className="skill-choice-description" data-testid={TESTIDS.skillChoiceText}>
            {skill.desc}
          </p>
          {fixedTarget !== null && (
            <p className="skill-choice-target">
              目标 <strong>{fixedTarget.label}</strong>
            </p>
          )}
          {targets !== null && (
            <fieldset className="skill-choice-targets">
              <legend>
                {targets.available.length === 0
                  ? "暂无可选目标"
                  : targets.selected.length === 0
                    ? "请选择目标"
                    : "目标"}
              </legend>
              <div className="skill-choice-seats">
                {targets.available.map(({ id, label }) => (
                  <Button
                    key={id}
                    type="button"
                    data-testid={TESTIDS.skillChoiceSeat(id)}
                    className="skill-choice-seat"
                    aria-pressed={targets.selected.includes(id)}
                    disabled={!interactive}
                    onClick={() => onIntent({ type: "toggleTarget", id })}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </fieldset>
          )}
        </div>
      </div>
    </BannerShell>
  );
}
