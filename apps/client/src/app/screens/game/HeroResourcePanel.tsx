// 组件收口：画像签、主动技卡和遣散操作复用 Base UI Button。
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import { MatchHeroCardFace } from "@app/components/card/MatchHeroCardFace";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { getAudio } from "@app/fx/audio";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import { heroById } from "@dafung/core/engine/heroes";
import {
  isActiveSkill,
  isTriggerSkill,
  skillById,
  skillCooldownLeft,
  type ActiveSkillDef,
} from "@dafung/core/engine/skills";
import type {
  HeroDismissalIntent,
  HeroDismissalView,
} from "@dafung/core/protocol/seat-interaction";
import type { SeatHero } from "@dafung/core/protocol/seat-record";
import { JINNANG_WRONG_PHASE } from "./jinnang-play";
import { TESTIDS } from "./testids";
import "./hero-resource-panel.css";

interface HeroDismissalControls {
  view: HeroDismissalView | null;
  interactive: boolean;
  act: (intent: HeroDismissalIntent) => void;
}

interface HeroPlayControls {
  options: readonly ChoiceOption[];
  canSelect: boolean;
  targeting: boolean;
  onSelect: (option: ChoiceOption) => void;
}

function SkillReadingText({
  heroName,
  skill,
  publicCooldownLeft,
}: {
  heroName: string;
  skill: ActiveSkillDef;
  publicCooldownLeft?: number;
}) {
  return (
    <div
      className="match-card-reading"
      data-testid={TESTIDS.skillReading}
      role="region"
      aria-label={`${heroName}·${skill.name}牌文`}
      tabIndex={0}
    >
      {publicCooldownLeft !== undefined && <div className="hero-skill-name">{skill.name}</div>}
      {skill.desc}
      <div className="hero-skill-period">冷却周期 {skill.cooldown} 轮</div>
      {publicCooldownLeft !== undefined && publicCooldownLeft > 0 && (
        <div className="hero-skill-period">冷却剩 {publicCooldownLeft} 轮</div>
      )}
    </div>
  );
}

export function SkillReading({
  heroId,
  skillId,
  cooldownLeft,
  children,
}: {
  heroId: string;
  skillId: string;
  cooldownLeft: number;
  children?: ReactNode;
}) {
  const hero = heroById(heroId);
  const skill = skillById(skillId);
  if (!isActiveSkill(skill)) throw new Error(`技能卡收到被动技 ${skillId}`);
  return (
    <div className="match-target-card">
      <MatchSkillCardFace heroId={heroId} skill={skill} cooldownLeft={cooldownLeft} size="detail" />
      <div className="match-target-card-copy">
        {children}
        <SkillReadingText heroName={hero.name} skill={skill} />
      </div>
    </div>
  );
}

function HeroResources({
  hero,
  round,
  play,
  roster,
  dismissal,
  visible,
}: {
  hero: SeatHero;
  round: number;
  play?: HeroPlayControls;
  roster: ReactNode;
  dismissal?: HeroDismissalControls;
  visible: boolean;
}) {
  const [inspectedId, setInspectedId] = useState<string>();
  const shelfReturn = useRef<{
    skillId: string;
    viewport: HTMLElement;
    scrollTop: number;
    entered: boolean;
  } | null>(null);
  const skillButtons = useRef(new Map<string, HTMLElement>());
  const backButton = useRef<HTMLElement>(null);
  const readOnly = dismissal === undefined;
  const heroName = heroById(hero.heroId).name;
  const skills = hero.skillIds.map(skillById);
  const activeSkills = skills.filter(isActiveSkill);
  const passiveSkills = skills.filter((skill) => !isActiveSkill(skill));
  const cards = activeSkills.map((skill) => {
    const option = play?.options.find(
      (choice) =>
        isSkillOption(choice) && choice.skillHeroId === hero.heroId && choice.skillId === skill.id,
    );
    if (play !== undefined && !play.targeting && option === undefined)
      throw new Error(`出牌窗缺少技能选项 ${hero.heroId}·${skill.id}`);
    const cooldownLeft = skillCooldownLeft(round, hero.lastFired[skill.id], skill.cooldown);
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
    return { skill, option, cooldownLeft, canSelect, reason };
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
      <>
        <SkillReading
          heroId={hero.heroId}
          skillId={detail.skill.id}
          cooldownLeft={detail.cooldownLeft}
        >
          {detail.reason !== undefined && (
            <p className="hero-skill-unavailable" role="status">
              {detail.reason}
            </p>
          )}
        </SkillReading>
        <Button
          ref={backButton}
          type="button"
          className="note-btn hero-skill-back"
          data-testid={TESTIDS.skillReadingBack}
          onClick={back}
        >
          返回名将
        </Button>
      </>
    );
  }

  return (
    <>
      {roster}
      <div className="hero-skill-shelf" data-testid={TESTIDS.heroInspectionSkills}>
        <div className="hero-skill-groups">
          {cards.length > 0 && (
            <div className="hero-skill-cards" role="group" aria-label="主动技">
              {cards.map(({ skill, option, cooldownLeft, canSelect, reason }) => {
                const reading = publicReading?.skill.id === skill.id;
                const label = [
                  `${canSelect ? "选中" : "查看"}${heroName}·${skill.name}`,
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
                    className="hero-resource-skill"
                    key={skill.id}
                    aria-label={label}
                    aria-pressed={reading}
                    data-ready={canSelect}
                    data-inactive={!readOnly && !canSelect && cooldownLeft === 0}
                    data-testid={TESTIDS.skillCard(hero.heroId, skill.id)}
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
                    <MatchSkillCardFace
                      heroId={hero.heroId}
                      skill={skill}
                      cooldownLeft={cooldownLeft}
                    />
                  </Button>
                );
              })}
            </div>
          )}
          {passiveSkills.length > 0 && (
            <section className="hero-passives" aria-label="被动技能">
              <h3>被动技能</h3>
              <dl>
                {passiveSkills.map((skill) => (
                  <div key={skill.id} data-testid={TESTIDS.heroInspectionSkill(skill.id)}>
                    <dt>
                      {skill.name} <span>{isTriggerSkill(skill) ? "时机触发" : "常驻"}</span>
                    </dt>
                    <dd>{skill.desc}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
        {publicReading !== undefined && (
          <div className="hero-public-skill-reading">
            <SkillReadingText
              heroName={heroName}
              skill={publicReading.skill}
              publicCooldownLeft={publicReading.cooldownLeft}
            />
          </div>
        )}
      </div>
      {dismissal !== undefined && <DismissHero heroId={hero.heroId} dismissal={dismissal} />}
    </>
  );
}

function DismissHero({ heroId, dismissal }: { heroId: string; dismissal: HeroDismissalControls }) {
  const hero = heroById(heroId);
  const option = dismissal.view?.options.find((option) => option.heroId === heroId);
  const armed = dismissal.view?.armedHeroId === heroId;
  const label = armed ? "确认遣散" : "遣散";
  const reason =
    option === undefined
      ? "己方回合可遣散"
      : !option.available
        ? option.reason
        : !dismissal.interactive
          ? "本座此刻不能操作"
          : undefined;
  return (
    <div className="hero-resource-actions" data-testid={TESTIDS.heroInspectionActions}>
      {reason !== undefined && <span>{reason}</span>}
      <Button
        type="button"
        className="hero-resource-dismiss"
        data-armed={armed}
        data-testid={TESTIDS.heroDismiss(heroId)}
        disabled={reason !== undefined}
        aria-label={`${label}${hero.name}`}
        onClick={() =>
          dismissal.act(
            armed ? { type: "confirmHeroDismissal" } : { type: "selectHeroToDismiss", heroId },
          )
        }
      >
        {label}
      </Button>
    </div>
  );
}

export function HeroResourcePanel({
  heroes,
  heroId,
  round,
  onSelectHero,
  play,
  dismissal,
  hidden,
  inert,
}: {
  heroes: readonly SeatHero[];
  heroId: string | undefined;
  round: number;
  onSelectHero: (id: string) => void;
  play?: HeroPlayControls;
  dismissal?: HeroDismissalControls;
  hidden?: boolean;
  inert?: boolean;
}) {
  const current = heroes.find((hero) => hero.heroId === heroId) ?? heroes[0];
  return (
    <section className="hero-resource-panel" aria-label="名将" hidden={hidden} inert={inert}>
      {current === undefined ? (
        <p className="hero-resource-empty">暂无名将</p>
      ) : (
        <HeroResources
          key={current.heroId}
          hero={current}
          round={round}
          play={play}
          dismissal={dismissal}
          visible={!hidden && !inert}
          roster={
            <nav
              className="hero-resource-roster"
              aria-label="切换名将"
              data-testid={TESTIDS.heroInspectionRoster}
            >
              {heroes.map(({ heroId }) => {
                const hero = heroById(heroId);
                return (
                  <Button
                    type="button"
                    key={heroId}
                    className="hero-resource-portrait"
                    data-testid={TESTIDS.heroInspectionSelect(heroId)}
                    aria-label={`查看${hero.name}`}
                    aria-pressed={heroId === current.heroId}
                    onClick={() => {
                      if (heroId !== current.heroId && dismissal?.view?.armedHeroId != null)
                        dismissal.act({ type: "cancelHeroDismissal" });
                      onSelectHero(heroId);
                    }}
                  >
                    <span aria-hidden="true">
                      <MatchHeroCardFace heroId={heroId} />
                    </span>
                    <span>{hero.name}</span>
                  </Button>
                );
              })}
            </nav>
          }
        />
      )}
    </section>
  );
}
