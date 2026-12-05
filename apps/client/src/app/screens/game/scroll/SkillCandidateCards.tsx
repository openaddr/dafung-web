// 组件收口：候选的轻点、长按和查阅沿用技能卡底件。
import { useState } from "react";
import { SkillCardButton } from "@app/components/card/SkillCardButton";
import {
  SkillCardDetails,
  type SkillCardDetailsProps,
} from "@app/components/card/SkillCardDetails";
import { SkillCardInspection } from "@app/components/card/SkillCardInspection";
import { TESTIDS } from "../testids";
import "./skill-candidate-cards.css";

interface SkillCandidateCardsProps {
  cards: readonly SkillCardDetailsProps[];
  selectedSkillId: string | null;
  interactive: boolean;
  onSelect: (skillId: string) => void;
}

interface CandidateInspection {
  card: SkillCardDetailsProps;
  trigger: HTMLElement;
  viewport: HTMLElement;
  scrollTop: number;
}

export function SkillCandidateCards({
  cards,
  selectedSkillId,
  interactive,
  onSelect,
}: SkillCandidateCardsProps) {
  const [inspection, setInspection] = useState<CandidateInspection | null>(null);
  const selected = cards.find(({ skill }) => skill.id === selectedSkillId);
  if (selectedSkillId !== null && selected === undefined)
    throw new Error(`缺少草选的候选技能牌 ${selectedSkillId}`);

  const inspect = (card: SkillCardDetailsProps, trigger: HTMLElement) => {
    const viewport = trigger.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport === null) throw new Error("候选技能牌缺少滚动视口");
    setInspection({ card, trigger, viewport, scrollTop: viewport.scrollTop });
  };

  return (
    <>
      <div className="skill-candidate-cards">
        {cards.map((card) => (
          <SkillCardButton
            {...card}
            key={card.skill.id}
            data-testid={TESTIDS.skillCard(card.skill.id)}
            className="skill-candidate-card"
            aria-pressed={card.skill.id === selectedSkillId}
            disabled={!interactive}
            onTap={() => onSelect(card.skill.id)}
            onLongPress={(trigger) => inspect(card, trigger)}
          />
        ))}
      </div>
      {selected !== undefined && (
        <section className="skill-candidate-reading" aria-label={`${selected.skill.name}牌文`}>
          <SkillCardDetails {...selected} />
        </section>
      )}
      {inspection !== null && (
        <SkillCardInspection
          {...inspection.card}
          open
          testid={TESTIDS.skillReading}
          finalFocus={() => inspection.trigger}
          onClose={() => {
            inspection.viewport.scrollTop = inspection.scrollTop;
            setInspection(null);
          }}
        />
      )}
    </>
  );
}
