// 组件收口：候选的轻点、长按和查阅沿用技能卡底件。
import { useState } from "react";
import { SkillCardButton } from "@app/components/card/SkillCardButton";
import {
  SkillCardDetails,
  type SkillCardDetailsProps,
} from "@app/components/card/SkillCardDetails";
import { SkillCardInspection } from "@app/components/card/SkillCardInspection";
import {
  captureSkillCardReadingOrigin,
  type SkillCardReadingOrigin,
} from "@app/components/card/skill-card-reading-origin";
import { TESTIDS } from "../testids";

interface SkillCandidateCardsProps {
  label?: string;
  cards: readonly SkillCardDetailsProps[];
  selectedSkillId: string | null;
  interactive: boolean;
  onSelect: (skillId: string) => void;
}

interface CandidateInspection {
  card: SkillCardDetailsProps;
  origin: SkillCardReadingOrigin;
}

export function SkillCandidateCards({
  label,
  cards,
  selectedSkillId,
  interactive,
  onSelect,
}: SkillCandidateCardsProps) {
  const [inspection, setInspection] = useState<CandidateInspection | null>(null);
  const reading = cards.find(({ skill }) => skill.id === selectedSkillId);
  if (selectedSkillId !== null && reading === undefined)
    throw new Error(`缺少草选的候选技能牌 ${selectedSkillId}`);

  return (
    <>
      <section className="skill-candidate-cards" aria-label={label}>
        {cards.map((card) => (
          <SkillCardButton
            key={card.skill.id}
            {...card}
            data-testid={TESTIDS.skillCard(card.skill.id)}
            className="skill-candidate-card"
            aria-pressed={card.skill.id === selectedSkillId}
            disabled={!interactive}
            onTap={() => onSelect(card.skill.id)}
            onLongPress={(trigger) =>
              setInspection({ card, origin: captureSkillCardReadingOrigin(trigger) })
            }
          />
        ))}
      </section>
      {reading !== undefined && (
        <section className="skill-candidate-reading" aria-label={`${reading.skill.name}牌文`}>
          <SkillCardDetails {...reading} textOnly />
        </section>
      )}
      {inspection !== null && (
        <SkillCardInspection
          {...inspection.card}
          open
          testid={TESTIDS.skillReading}
          origin={inspection.origin}
          onClose={() => setInspection(null)}
        />
      )}
    </>
  );
}
