// 组件收口：技能牌复用 SkillCardButton，查阅弹窗和返回钮走现成底件。
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import { heldSkillCardState } from "@app/components/card/held-skill-card-state";
import { SkillCardButton } from "@app/components/card/SkillCardButton";
import {
  SkillCardDetails,
  type SkillCardDetailsProps,
} from "@app/components/card/SkillCardDetails";
import { SkillCardInspection } from "@app/components/card/SkillCardInspection";
import { getAudio } from "@app/fx/audio";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import type { HeldSkill } from "@dafung/core/engine/held-skills";
import { isActiveSkill, type SkillDef } from "@dafung/core/engine/skills";
import { JINNANG_WRONG_PHASE } from "./jinnang-play";
import { TESTIDS } from "./testids";
import "./skill-resource-panel.css";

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
    return { unavailableReason: option.reason };
  }
  if (!play.canSelect) return { unavailableReason: "本座此刻不能操作" };
  return {
    select: () => {
      getAudio().play("jinnangSelect");
      play.onSelect(option);
    },
  };
}

function skillShelfPosition(trigger: HTMLElement) {
  const viewport = trigger.closest<HTMLElement>(
    '[data-peek-scroll], [data-slot="scroll-area-viewport"]',
  );
  if (viewport === null) throw new Error("技能牌缺少滚动视口");
  return { trigger, viewport, scrollTop: viewport.scrollTop };
}

export function SkillReading({
  selected = false,
  ...details
}: SkillCardDetailsProps & { selected?: boolean }) {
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
    </div>
  );
}

export function SkillResourcePanel({
  heldSkills,
  round,
  readOnly = false,
  play,
  hidden,
  inert,
}: {
  heldSkills: readonly HeldSkill[];
  round: number;
  readOnly?: boolean;
  play?: SkillPlayControls;
  hidden?: boolean;
  inert?: boolean;
}) {
  const visible = !hidden && !inert;
  const [readingId, setReadingId] = useState<string>();
  const [inspection, setInspection] = useState<{
    skillId: string;
    origin: ReturnType<typeof skillShelfPosition>;
  } | null>(null);
  const shelfReturn = useRef<(ReturnType<typeof skillShelfPosition> & { entered: boolean }) | null>(
    null,
  );
  const backButton = useRef<HTMLElement>(null);
  const cards = heldSkills.map((held) => {
    const card = heldSkillCardState(held, round);
    return { card, offer: readOnly ? null : activeSkillOffer(card.skill, play) };
  });
  const reading = cards.find(({ card }) => card.skill.id === readingId);
  const inspected = cards.find(({ card }) => card.skill.id === inspection?.skillId);
  if (readingId !== undefined && reading === undefined) setReadingId(undefined);
  if (inspection !== null && inspected === undefined) setInspection(null);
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
      origin.viewport.scrollTop = origin.scrollTop;
      origin.trigger.focus({ preventScroll: true });
    }
  }, [showingReading, visible]);

  return (
    <>
      <section className="skill-resource-panel" aria-label="技能" hidden={hidden} inert={inert}>
        {heldSkills.length === 0 && (
          <div className="skill-resource-empty">
            <p>暂无技能</p>
            {!readOnly && round === 1 && <p>第 2 轮开始时选择第一项技能</p>}
          </div>
        )}
        <div className="skill-cards" data-testid={TESTIDS.heldSkills} hidden={showingReading}>
          {cards.map(({ card, offer }) => {
            const { skill } = card;
            const inspect = (trigger: HTMLElement) =>
              setInspection({ skillId: skill.id, origin: skillShelfPosition(trigger) });
            return (
              <SkillCardButton
                {...card}
                key={skill.id}
                className="skill-resource-card"
                data-ready={offer?.select !== undefined}
                data-testid={TESTIDS.skillCard(skill.id)}
                aria-haspopup={readOnly ? "dialog" : undefined}
                unavailableReason={offer?.unavailableReason}
                onTap={
                  readOnly
                    ? inspect
                    : (trigger) => {
                        shelfReturn.current = { ...skillShelfPosition(trigger), entered: false };
                        if (offer?.select !== undefined) offer.select();
                        else setReadingId(skill.id);
                      }
                }
                onLongPress={inspect}
              />
            );
          })}
        </div>
        {reading !== undefined && (
          <>
            <SkillReading {...reading.card} unavailableReason={reading.offer?.unavailableReason} />
            <Button
              ref={backButton}
              type="button"
              className="note-btn skill-back"
              data-testid={TESTIDS.skillReadingBack}
              onClick={back}
            >
              返回技能
            </Button>
          </>
        )}
      </section>
      {inspection !== null && inspected !== undefined && (
        <SkillCardInspection
          {...inspected.card}
          unavailableReason={inspected.offer?.unavailableReason}
          testid={TESTIDS.skillReading}
          open
          finalFocus={() => inspection.origin.trigger}
          onClose={() => {
            inspection.origin.viewport.scrollTop = inspection.origin.scrollTop;
            setInspection(null);
          }}
        />
      )}
    </>
  );
}
