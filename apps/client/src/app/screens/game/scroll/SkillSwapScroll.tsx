// 组件收口：换技沿用 BannerShell 与候选技能卡的查阅和草选。
import { useLayoutEffect, useRef, useState } from "react";
import { heldSkillCardState } from "@app/components/card/held-skill-card-state";
import type { HeldSkill } from "@dafung/core/engine/held-skills";
import { skillById } from "@dafung/core/engine/skills";
import type { SeatIntent, SkillSwapInteractionView } from "@dafung/core/protocol/seat-interaction";
import { BannerButton, BannerShell } from "./BannerShell";
import { SkillCandidateCards } from "./SkillCandidateCards";
import "./skill-swap-scroll.css";

export function SkillSwapScroll({
  view,
  round,
  heldSkills,
  interactive,
  onIntent,
}: {
  view: SkillSwapInteractionView;
  round: number;
  heldSkills: readonly HeldSkill[];
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}) {
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [heldPreviewId, setHeldPreviewId] = useState<string | null>(null);
  const heldCards = heldSkills.map((held) => heldSkillCardState(held, round));
  const incoming = view.newSkillId === null ? null : skillById(view.newSkillId);
  const outgoing = view.oldSkillId === null ? null : skillById(view.oldSkillId);
  const heading = useRef<HTMLSpanElement>(null);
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
      className="skill-swap-scroll"
      bodyKey={incoming === null ? "new" : "held"}
      headingAside={
        <span className="skill-swap-step" ref={heading} tabIndex={-1}>
          {incoming === null ? "选择新技能" : "选择要换下的技能"}
        </span>
      }
      footer={
        <div className="skill-swap-actions">
          <span className="skill-swap-preview" role="status">
            {incoming !== null && outgoing !== null
              ? `${outgoing.name} 换为 ${incoming.name}`
              : "锦囊已消耗"}
          </span>
          {incoming !== null && (
            <BannerButton disabled={!interactive} onClick={() => changeStep({ type: "back" })}>
              重选新技
            </BannerButton>
          )}
          <BannerButton disabled={!interactive} onClick={() => onIntent({ type: "keepSkills" })}>
            不换
          </BannerButton>
          {incoming === null ? (
            <BannerButton
              primary
              disabled={!interactive || candidateId === null}
              onClick={() => {
                if (candidateId === null) throw new Error("尚未草选新技");
                changeStep({ type: "selectSkillSwapCandidate", skillId: candidateId });
              }}
            >
              选这项新技
            </BannerButton>
          ) : (
            <BannerButton
              primary
              disabled={!interactive || !view.canConfirm}
              onClick={() => onIntent({ type: "confirm" })}
            >
              确认换技
            </BannerButton>
          )}
        </div>
      }
    >
      {incoming === null ? (
        <div className="skill-swap-comparison">
          <section>
            <h3>候选新技</h3>
            <SkillCandidateCards
              cards={view.candidates.map(({ id }) => ({ skill: skillById(id) }))}
              selectedSkillId={candidateId}
              interactive={interactive}
              onSelect={(skillId) => setCandidateId(candidateId === skillId ? null : skillId)}
            />
          </section>
          <section className="skill-swap-held">
            <h3>已有技能</h3>
            <SkillCandidateCards
              cards={heldCards}
              selectedSkillId={heldPreviewId}
              interactive={interactive}
              readOnly
              onSelect={(skillId) =>
                setHeldPreviewId((previous) => (previous === skillId ? null : skillId))
              }
            />
          </section>
        </div>
      ) : (
        <SkillCandidateCards
          cards={heldCards}
          comparisonCard={{ skill: incoming }}
          selectedSkillId={view.oldSkillId}
          interactive={interactive}
          onSelect={(skillId) => onIntent({ type: "selectSkillToReplace", skillId })}
        />
      )}
    </BannerShell>
  );
}
