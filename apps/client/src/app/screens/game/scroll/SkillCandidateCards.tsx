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
import "./skill-candidate-cards.css";

interface SkillCandidateCardsProps {
  cards: readonly SkillCardDetailsProps[];
  comparisonCard?: SkillCardDetailsProps;
  selectedSkillId: string | null;
  interactive: boolean;
  readOnly?: boolean;
  onSelect: (skillId: string) => void;
}

interface CandidateInspection {
  card: SkillCardDetailsProps;
  origin: SkillCardReadingOrigin;
}

export function SkillCandidateCards({
  cards,
  comparisonCard,
  selectedSkillId,
  interactive,
  readOnly = false,
  onSelect,
}: SkillCandidateCardsProps) {
  const [inspection, setInspection] = useState<CandidateInspection | null>(null);
  const [readingComparison, setReadingComparison] = useState(false);
  const selected = cards.find(({ skill }) => skill.id === selectedSkillId);
  if (selectedSkillId !== null && selected === undefined)
    throw new Error(`缺少草选的候选技能牌 ${selectedSkillId}`);
  const reading = readingComparison || selected === undefined ? comparisonCard : selected;
  const row = comparisonCard === undefined ? cards : [comparisonCard, ...cards];

  return (
    <>
      <div className="skill-candidate-cards">
        {row.map((card) => {
          const comparing = card === comparisonCard;
          const viewing = readOnly || comparing;
          return (
            <SkillCardButton
              {...card}
              key={card.skill.id}
              data-testid={TESTIDS.skillCard(card.skill.id)}
              className="skill-candidate-card"
              data-comparison-card={comparing || undefined}
              aria-description={comparing ? "已选新技" : undefined}
              aria-expanded={viewing ? reading === card : undefined}
              aria-pressed={viewing ? undefined : card.skill.id === selectedSkillId}
              disabled={!interactive}
              onTap={() => {
                setReadingComparison(comparing);
                if (!comparing) onSelect(card.skill.id);
              }}
              onLongPress={(trigger) =>
                setInspection({ card, origin: captureSkillCardReadingOrigin(trigger) })
              }
            />
          );
        })}
      </div>
      {reading !== undefined && (
        <section className="skill-candidate-reading" aria-label={`${reading.skill.name}牌文`}>
          <SkillCardDetails {...reading} />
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
