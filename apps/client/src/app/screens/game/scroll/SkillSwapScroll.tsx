import { useLayoutEffect, useRef } from "react";
import { SKILL_MOMENT_LABEL } from "@app/components/card/skill-timing";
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
  const incoming = view.candidates.find(({ id }) => id === view.newSkillId);
  const outgoing = view.held.find(({ id }) => id === view.oldSkillId);
  const heading = useRef<HTMLHeadingElement>(null);
  const changedStep = useRef(false);
  const changeStep = (intent: SeatIntent) => {
    changedStep.current = true;
    onIntent(intent);
  };
  useLayoutEffect(() => {
    if (changedStep.current) {
      changedStep.current = false;
      heading.current?.focus({ preventScroll: true });
    }
  }, [view.newSkillId]);
  return (
    <BannerShell
      title="随机应变"
      className="skill-draft-scroll skill-swap-scroll"
      bodyKey={incoming === undefined ? "new" : "held"}
      footer={
        <div className="skill-decision-actions">
          <span role="status">
            {incoming && outgoing ? `${outgoing.name} 换为 ${incoming.name}` : "锦囊已消耗"}
          </span>
          {incoming !== undefined && (
            <BannerButton disabled={!interactive} onClick={() => changeStep({ type: "back" })}>
              重选新技
            </BannerButton>
          )}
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
      {incoming === undefined ? (
        <section>
          <h3 className="skill-step-heading" ref={heading} tabIndex={-1}>
            选择新技能
          </h3>
          <SkillCandidateList
            candidates={view.candidates}
            selectedSkillId={null}
            interactive={interactive}
            onSelect={(skillId) => changeStep({ type: "selectSkillSwapCandidate", skillId })}
          />
        </section>
      ) : (
        <div className="skill-swap-comparison">
          <section className="skill-swap-incoming">
            <span className="skill-candidate-type">
              新技 · {incoming.category}
              {incoming.when !== undefined && " · " + SKILL_MOMENT_LABEL[incoming.when]}
            </span>
            <h3>{incoming.name}</h3>
            <p>{incoming.desc}</p>
            {incoming.cooldown !== undefined && (
              <span className="skill-candidate-period">冷却周期 {incoming.cooldown} 轮</span>
            )}
          </section>
          <section className="skill-swap-held">
            <h3 className="skill-step-heading" ref={heading} tabIndex={-1}>
              选择要换下的技能
            </h3>
            <SkillCandidateList
              candidates={view.held}
              selectedSkillId={view.oldSkillId}
              interactive={interactive}
              onSelect={(skillId) => onIntent({ type: "selectSkillToReplace", skillId })}
            />
          </section>
        </div>
      )}
    </BannerShell>
  );
}
