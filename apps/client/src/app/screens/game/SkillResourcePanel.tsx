// 组件收口：技能牌复用 SkillCardButton，查阅弹窗和返回钮走现成底件。
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Sym } from "@app/screens/shared/Sym";
import { TargetActionButton } from "./TargetActionButton";
import { heldSkillCardState } from "@app/components/card/held-skill-card-state";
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
import { skillCategoryLabel } from "@app/components/card/skill-category-label";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import type { HeldSkill } from "@dafung/core/engine/held-skills";
import { isActiveSkill, type SkillDef } from "@dafung/core/engine/skills";
import { JINNANG_WRONG_PHASE } from "./jinnang-play";
import { TESTIDS } from "./testids";

interface SkillPlayControls {
  options: readonly ChoiceOption[];
  canSelect: boolean;
  targeting: boolean;
  onSelect: (option: ChoiceOption) => void;
}

interface SkillPlayOffer {
  unavailableReason?: string;
  select?: () => void;
}

function activeSkillOffer(
  skill: SkillDef,
  play: SkillPlayControls | undefined,
): SkillPlayOffer | null {
  if (!isActiveSkill(skill)) return null;
  if (play === undefined) return { unavailableReason: JINNANG_WRONG_PHASE };
  if (play.targeting) return { unavailableReason: "请先完成当前目标选择" };
  const option = play.options.find(
    (choice) => isSkillOption(choice) && choice.skillId === skill.id,
  );
  if (option === undefined) throw new Error(`出牌窗缺少技能选项 ${skill.id}`);
  if (!option.available) {
    if (option.reason === undefined) throw new Error(`选项 ${option.id} 缺少不可用原因`);
    // 持有牌和读屏名已标出剩余轮数，避免再读一遍冷却原因。
    if (option.skillCooldownLeft !== undefined && option.skillCooldownLeft > 0) return null;
    return { unavailableReason: option.reason };
  }
  if (!play.canSelect) return { unavailableReason: "现在不能操作" };
  return {
    select: () => play.onSelect(option),
  };
}

export function SkillReading({
  selected = false,
  children,
  ...details
}: SkillCardDetailsProps & { selected?: boolean; children: ReactNode }) {
  const reading = useRef<HTMLDivElement>(null);
  const name = details.skill.name;
  useLayoutEffect(() => {
    if (selected) reading.current!.focus({ preventScroll: true });
  }, [selected, name]);
  return (
    <div
      ref={reading}
      className="skill-resource-reading"
      data-testid={TESTIDS.skillReading}
      data-selected={selected || undefined}
      role="region"
      aria-label={`${name}牌文`}
      tabIndex={0}
    >
      <SkillCardDetails {...details} />
      {children}
    </div>
  );
}

export function SkillResourcePanel({
  heldSkills,
  round,
  nextDraftRound,
  readOnly = false,
  play,
  hidden,
  inert,
}: {
  heldSkills: readonly HeldSkill[];
  round: number;
  play?: SkillPlayControls;
  hidden?: boolean;
  inert?: boolean;
} & (
  | { readOnly: true; nextDraftRound?: never }
  | { readOnly?: false; nextDraftRound: number | null }
)) {
  const visible = !hidden && !inert;
  const [readingId, setReadingId] = useState<string>();
  const [readingLost, setReadingLost] = useState(false);
  const [inspection, setInspection] = useState<{
    skillId: string;
    origin: SkillCardReadingOrigin;
  } | null>(null);
  const shelfReturn = useRef<(SkillCardReadingOrigin & { entered: boolean }) | null>(null);
  const backButton = useRef<HTMLElement>(null);
  const cards = heldSkills.map((held) => {
    const card = heldSkillCardState(held, round);
    return { card, offer: readOnly ? null : activeSkillOffer(card.skill, play) };
  });
  const activeCards = cards.filter(({ card }) => isActiveSkill(card.skill));
  const passiveCards = cards.filter(({ card }) => !isActiveSkill(card.skill));
  const reading = cards.find(({ card }) => card.skill.id === readingId);
  const inspected = cards.find(({ card }) => card.skill.id === inspection?.skillId);
  if (
    (readingId !== undefined && reading === undefined) ||
    (inspection !== null && inspected === undefined)
  ) {
    setReadingId(undefined);
    setInspection(null);
    setReadingLost(true);
  }
  const showingReading = reading !== undefined;
  const back = () => setReadingId(undefined);
  useDialogStackSlot(showingReading && visible, false, back);
  useLayoutEffect(() => {
    const origin = shelfReturn.current;
    if (!visible || origin === null) return;
    if (showingReading) {
      if (origin.entered) return;
      origin.entered = true;
      origin.viewport.scrollTop = 0;
      backButton.current!.focus({ preventScroll: true });
    } else {
      shelfReturn.current = null;
      origin.restoreScroll();
      origin.trigger.focus({ preventScroll: true });
    }
  }, [showingReading, visible]);

  return (
    <>
      <section className="skill-resource-panel" aria-label="技能" hidden={hidden} inert={inert}>
        {readingLost && (
          <p className="skill-resource-lost" role="status">
            已不再持有原先查阅的技能
          </p>
        )}
        {heldSkills.length === 0 && nextDraftRound == null && (
          <p className="skill-resource-note">暂无技能</p>
        )}
        <div className="skill-cards" data-testid={TESTIDS.heldSkills} hidden={showingReading}>
          {[activeCards, passiveCards].map((group) => {
            if (group.length === 0) return null;
            const category = skillCategoryLabel(group[0].card.skill);
            return (
              <section className="skill-card-row" key={category} aria-label={category}>
                {group.map(({ card, offer }) => {
                  const { skill } = card;
                  const inspect = (trigger: HTMLElement) => {
                    setReadingLost(false);
                    setInspection({
                      skillId: skill.id,
                      origin: captureSkillCardReadingOrigin(trigger, { includeMatchPanel: true }),
                    });
                  };
                  return (
                    <SkillCardButton
                      key={skill.id}
                      pressScope={visible && !showingReading}
                      {...card}
                      className="skill-resource-card"
                      data-ready={offer?.select !== undefined}
                      data-testid={TESTIDS.skillCard(skill.id)}
                      aria-haspopup={readOnly ? "dialog" : undefined}
                      unavailableReason={offer?.unavailableReason}
                      onTap={
                        readOnly
                          ? inspect
                          : (trigger) => {
                              setReadingLost(false);
                              shelfReturn.current = {
                                ...captureSkillCardReadingOrigin(trigger, {
                                  includeMatchPanel: true,
                                }),
                                entered: false,
                              };
                              if (offer?.select !== undefined) offer.select();
                              else setReadingId(skill.id);
                            }
                      }
                      onLongPress={inspect}
                    />
                  );
                })}
              </section>
            );
          })}
          {visible && !showingReading && nextDraftRound != null && (
            <p className="skill-resource-note" aria-hidden={inspection !== null}>
              下次选择技能 · 第 {nextDraftRound} 轮
            </p>
          )}
        </div>
        {reading !== undefined && (
          <SkillReading {...reading.card} unavailableReason={reading.offer?.unavailableReason}>
            <TargetActionButton
              ref={backButton}
              className="skill-back"
              aria-label="返回技能"
              data-testid={TESTIDS.skillReadingBack}
              onClick={back}
            >
              <Sym name="back" size={22} />
            </TargetActionButton>
          </SkillReading>
        )}
      </section>
      {inspection !== null && inspected !== undefined && (
        <SkillCardInspection
          {...inspected.card}
          unavailableReason={inspected.offer?.unavailableReason}
          testid={TESTIDS.skillReading}
          open
          origin={inspection.origin}
          onClose={() => setInspection(null)}
        />
      )}
    </>
  );
}
