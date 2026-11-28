// 组件收口:诸侯详情的名将和珍宝正文，卡面从现役藏品复用，选中走 Base UI Button。
import { useState } from "react";
import { Button } from "@base-ui/react/button";
import { Lihui } from "@app/components/card/HeroCardFace";
import { SkillCardFace } from "@app/components/card/SkillCardFace";
import { SealEmpty } from "@app/screens/shared/ArtifactEmpty";
import { heroById } from "@dafung/core/engine/heroes";
import { isActiveSkill, skillById } from "@dafung/core/engine/skills";
import { isSkillBook } from "@dafung/core/engine/treasures";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { treasureFace } from "./PileModal";
import { TESTIDS } from "./testids";

type Hero = WarlordDetails["heroes"][number];
type Treasure = WarlordDetails["treasures"][number];

function HeroSkills({ hero }: { hero: Hero }) {
  const [selected, setSelected] = useState<string | null>(null);
  const skills = hero.skillIds.map(skillById);
  const active = skills.filter(isActiveSkill);
  const passive = skills.filter((skill) => !isActiveSkill(skill));
  const inspecting = active.find((skill) => skill.id === selected) ?? active[0];
  return (
    <div className="zl-hero-skills" data-testid={TESTIDS.heroInspectionSkills}>
      <div>
        {active.length > 0 && (
          <div className="zl-asset-shelf">
            {active.map((skill) => {
              const inspect = {
                "aria-label": `查看${skill.name}`,
                "aria-pressed": skill.id === inspecting?.id,
                onClick: () => setSelected(skill.id),
              };
              return (
                <SkillCardFace
                  key={skill.id}
                  className="zl-skill-card"
                  heroId={hero.heroId}
                  skillId={skill.id}
                  selectProps={{ ...inspect, tabIndex: -1 }}
                  inspectProps={inspect}
                />
              );
            })}
          </div>
        )}
        {passive.map((skill) => (
          <section
            className="zl-skill-copy"
            key={skill.id}
            data-testid={TESTIDS.heroInspectionSkill(skill.id)}
          >
            <h3>{skill.name}</h3>
            <p>{skill.desc}</p>
          </section>
        ))}
      </div>
      {inspecting !== undefined && (
        <section className="zl-skill-copy" data-testid={TESTIDS.heroInspectionSkill(inspecting.id)}>
          <h3>{inspecting.name}</h3>
          <p>{inspecting.desc}</p>
          <small>冷却 {inspecting.cooldown} 轮</small>
        </section>
      )}
    </div>
  );
}

export function SeatHeroes({
  heroes,
  heroId,
  onSelect,
}: {
  heroes: readonly Hero[];
  heroId: string | undefined;
  onSelect: (heroId: string) => void;
}) {
  const selected = heroes.find((hero) => hero.heroId === heroId) ?? heroes[0];
  return (
    <div data-testid={TESTIDS.seatHeroModal}>
      {selected === undefined ? (
        <div className="zl-empty">
          <SealEmpty char="将" note="虚位以待" title="暂无名将" />
        </div>
      ) : (
        <>
          <nav
            className="zl-asset-shelf"
            aria-label="切换名将"
            data-testid={TESTIDS.heroInspectionRoster}
          >
            {heroes.map((slot) => {
              const hero = heroById(slot.heroId);
              return (
                <Button
                  key={hero.id}
                  type="button"
                  className="zl-hero-portrait"
                  data-testid={TESTIDS.heroInspectionSelect(hero.id)}
                  aria-label={`查看${hero.name}`}
                  aria-pressed={hero.id === selected.heroId}
                  onClick={() => onSelect(hero.id)}
                >
                  <Lihui src={hero.image} name={hero.name} />
                  <strong>{hero.name}</strong>
                </Button>
              );
            })}
          </nav>
          <HeroSkills key={selected.heroId} hero={selected} />
        </>
      )}
    </div>
  );
}

export function SeatTreasures({
  treasures,
  selected,
  onSelect,
}: {
  treasures: readonly Treasure[];
  selected: Treasure | undefined;
  onSelect: (name: string) => void;
}) {
  const groups = new Map<string, { treasure: Treasure; count: number }>();
  for (const treasure of treasures) {
    const group = groups.get(treasure.name);
    if (group === undefined) groups.set(treasure.name, { treasure, count: 1 });
    else group.count++;
  }
  return (
    <div data-testid={TESTIDS.seatGemModal}>
      {selected === undefined ? (
        <div className="zl-empty">
          <SealEmpty char="宝" note="库中尚空" title="暂无珍宝" />
        </div>
      ) : (
        <>
          <div className="zl-asset-shelf">
            {[...groups.values()].map(({ treasure, count }) => (
              <Button
                key={treasure.name}
                type="button"
                className="zl-treasure"
                aria-label={`查看${treasure.name}，${count} 件`}
                aria-pressed={treasure.name === selected.name}
                onClick={() => onSelect(treasure.name)}
              >
                {treasureFace(treasure)}
                {count > 1 && <span className="zl-treasure-count">×{count}</span>}
              </Button>
            ))}
          </div>
          {isSkillBook(selected) && (
            <p className="zl-treasure-effect">{skillById(selected.skillId).desc}</p>
          )}
        </>
      )}
    </div>
  );
}
