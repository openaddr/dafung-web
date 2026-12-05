// 组件收口：查阅、选技和返回均复用 Base UI Button。
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { SKILL_MOMENT_LABEL } from "@app/components/card/skill-timing";
import { skillCategoryLabel } from "@dafung/core/room/skill-face";
import { getAudio } from "@app/fx/audio";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import type { HeldSkill } from "@dafung/core/engine/held-skills";
import {
  isActiveSkill,
  isTriggerSkill,
  skillById,
  skillCooldownLeft,
  type ActiveSkillDef,
} from "@dafung/core/engine/skills";
import { JINNANG_WRONG_PHASE } from "./jinnang-play";
import { TESTIDS } from "./testids";
import "./skill-resource-panel.css";

interface SkillPlayControls {
  options: readonly ChoiceOption[];
  canSelect: boolean;
  targeting: boolean;
  onSelect: (option: ChoiceOption) => void;
}

function SkillReadingText({
  skill,
  publicCooldownLeft,
}: {
  skill: ActiveSkillDef;
  publicCooldownLeft?: number;
}) {
  return (
    <div
      className="match-card-reading"
      data-testid={TESTIDS.skillReading}
      role="region"
      aria-label={`${skill.name}牌文`}
      tabIndex={0}
    >
      {publicCooldownLeft !== undefined && <div className="skill-name">{skill.name}</div>}
      {skill.desc}
      <div className="skill-period">冷却周期 {skill.cooldown} 轮</div>
      {publicCooldownLeft !== undefined && publicCooldownLeft > 0 && (
        <div className="skill-period">冷却剩 {publicCooldownLeft} 轮</div>
      )}
    </div>
  );
}

export function SkillReading({
  skillId,
  cooldownLeft,
  children,
}: {
  skillId: string;
  cooldownLeft: number;
  children?: ReactNode;
}) {
  const skill = skillById(skillId);
  if (!isActiveSkill(skill)) throw new Error(`技能卡收到被动技 ${skillId}`);
  return (
    <div className="match-target-card">
      <MatchSkillCardFace skill={skill} cooldownLeft={cooldownLeft} size="detail" />
      <div className="match-target-card-copy">
        {children}
        <SkillReadingText skill={skill} />
      </div>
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
  const [inspectedId, setInspectedId] = useState<string>();
  const shelfReturn = useRef<{
    skillId: string;
    viewport: HTMLElement;
    scrollTop: number;
    entered: boolean;
  } | null>(null);
  const skillButtons = useRef(new Map<string, HTMLElement>());
  const backButton = useRef<HTMLElement>(null);
  const skills = heldSkills.map((held) => ({ skill: skillById(held.skillId), held }));
  const passiveSkills = skills.filter(({ skill }) => !isActiveSkill(skill));
  const cards = skills.flatMap(({ skill, held }) => {
    if (!isActiveSkill(skill)) return [];
    const option = play?.options.find(
      (choice) => isSkillOption(choice) && choice.skillId === skill.id,
    );
    if (play !== undefined && !play.targeting && option === undefined)
      throw new Error(`出牌窗缺少技能选项 ${skill.id}`);
    const cooldownLeft = skillCooldownLeft(round, held.lastFiredRound, skill.cooldown);
    const canSelect = play?.canSelect === true && option?.available === true;
    let reason: string | undefined;
    if (!readOnly && !canSelect) {
      if (option?.available === false) {
        if (option.reason === undefined) throw new Error(`选项 ${option.id} 缺少不可用原因`);
        reason = option.reason;
      } else if (play === undefined) {
        reason = JINNANG_WRONG_PHASE;
      } else {
        reason = "本座此刻不能操作";
      }
    }
    return [{ skill, option, cooldownLeft, canSelect, reason }];
  });
  const selected = cards.find(({ skill }) => skill.id === inspectedId);
  if (inspectedId !== undefined && selected === undefined) setInspectedId(undefined);
  const detail = readOnly ? undefined : selected;
  const publicReading = readOnly ? (selected ?? cards[0]) : undefined;
  const showingDetail = detail !== undefined;
  const back = () => setInspectedId(undefined);
  useDialogStackSlot(showingDetail && visible, false, back);
  useLayoutEffect(() => {
    const origin = shelfReturn.current;
    if (!visible || origin === null) return;
    if (showingDetail) {
      if (origin.entered) return;
      origin.entered = true;
      origin.viewport.scrollTop = 0;
      backButton.current?.focus({ preventScroll: true });
    } else {
      shelfReturn.current = null;
      origin.viewport.scrollTop = origin.scrollTop;
      skillButtons.current.get(origin.skillId)?.focus({ preventScroll: true });
    }
  }, [showingDetail, visible]);

  if (detail !== undefined) {
    return (
      <section className="skill-resource-panel" aria-label="技能" hidden={hidden} inert={inert}>
        <SkillReading skillId={detail.skill.id} cooldownLeft={detail.cooldownLeft}>
          {detail.reason !== undefined && (
            <p className="skill-unavailable" role="status">
              {detail.reason}
            </p>
          )}
        </SkillReading>
        <Button
          ref={backButton}
          type="button"
          className="note-btn skill-back"
          data-testid={TESTIDS.skillReadingBack}
          onClick={back}
        >
          返回技能
        </Button>
      </section>
    );
  }

  return (
    <section className="skill-resource-panel" aria-label="技能" hidden={hidden} inert={inert}>
      {heldSkills.length === 0 && (
        <div className="skill-resource-empty">
          <p>暂无技能</p>
          {!readOnly && round === 1 && <p>第 2 轮开始时选择第一项技能</p>}
        </div>
      )}
      <div className="skill-shelf" data-testid={TESTIDS.heldSkills}>
        {cards.length > 0 && (
          <section className="skill-active-group" aria-label="主动技">
            <h3>主动技</h3>
            <div className="skill-cards">
              {cards.map(({ skill, option, cooldownLeft, canSelect, reason }) => {
                const reading = publicReading?.skill.id === skill.id;
                const label = [
                  `${canSelect ? "选中" : "查看"}${skill.name}`,
                  cooldownLeft > 0 ? `冷却剩 ${cooldownLeft} 轮` : reason,
                ]
                  .filter(Boolean)
                  .join("，");
                return (
                  <Button
                    ref={(node) => {
                      if (node === null) skillButtons.current.delete(skill.id);
                      else skillButtons.current.set(skill.id, node);
                    }}
                    type="button"
                    className="skill-resource-card"
                    key={skill.id}
                    aria-label={label}
                    aria-pressed={reading}
                    data-ready={canSelect}
                    data-inactive={!readOnly && !canSelect && cooldownLeft === 0}
                    data-testid={TESTIDS.skillCard(skill.id)}
                    onClick={(event) => {
                      if (readOnly) {
                        setInspectedId(skill.id);
                      } else if (play !== undefined && option?.available === true && canSelect) {
                        getAudio().play("jinnangSelect");
                        play.onSelect(option);
                      } else {
                        const viewport =
                          event.currentTarget.closest<HTMLElement>("[data-peek-scroll]");
                        if (viewport === null) throw new Error("查阅技能缺少右栏正文");
                        shelfReturn.current = {
                          skillId: skill.id,
                          viewport,
                          scrollTop: viewport.scrollTop,
                          entered: false,
                        };
                        setInspectedId(skill.id);
                      }
                    }}
                  >
                    <MatchSkillCardFace skill={skill} cooldownLeft={cooldownLeft} />
                  </Button>
                );
              })}
            </div>
            {publicReading !== undefined && (
              <div className="public-skill-reading">
                <SkillReadingText
                  skill={publicReading.skill}
                  publicCooldownLeft={publicReading.cooldownLeft}
                />
              </div>
            )}
          </section>
        )}
        {passiveSkills.length > 0 && (
          <section className="skill-passives" aria-label="被动技能">
            <h3>被动技能</h3>
            <dl>
              {passiveSkills.map(({ skill, held }) => {
                const trigger = isTriggerSkill(skill) ? skill : undefined;
                const cooldown = trigger?.cooldown;
                const remaining =
                  cooldown === undefined
                    ? 0
                    : skillCooldownLeft(round, held.lastFiredRound, cooldown);
                return (
                  <div key={skill.id} data-testid={TESTIDS.heldSkill(skill.id)}>
                    <dt>
                      {skill.name}
                      <span>
                        {skillCategoryLabel(skill)}
                        {trigger !== undefined && ` · ${SKILL_MOMENT_LABEL[trigger.when]}`}
                      </span>
                    </dt>
                    <dd>{skill.desc}</dd>
                    {cooldown !== undefined && (
                      <dd className="skill-period">
                        冷却周期 {cooldown} 轮{remaining > 0 && ` · 冷却剩 ${remaining} 轮`}
                      </dd>
                    )}
                    {trigger !== undefined && (trigger.fireResetsMarks || held.marks > 0) && (
                      <dd className="skill-period">标记 {held.marks}</dd>
                    )}
                  </div>
                );
              })}
            </dl>
          </section>
        )}
      </div>
    </section>
  );
}
