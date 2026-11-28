// 组件收口：BannerShell 与 BannerButton 承接拍板，整张候选卡复用 SelectableFaceButton。
import { useState } from "react";
import { MatchHeroCardFace } from "@app/components/card/MatchHeroCardFace";
import { SelectableFaceButton } from "@app/components/card/SelectableFaceButton";
import { heroById } from "@dafung/core/engine/heroes";
import { skillById } from "@dafung/core/engine/skills";
import type { RecruitmentOption } from "@dafung/core/protocol/wire";
import { TESTIDS } from "../testids";
import { BannerButton, BannerShell } from "./BannerShell";
import { SCROLL_TESTIDS as T } from "./testids";
import "./recruitment-scroll.css";

interface HeroPickScrollProps {
  tileName: string;
  options: readonly RecruitmentOption[];
  interactive: boolean;
  onChoose: (optionId: string) => void;
}

export function HeroPickScroll({ tileName, options, interactive, onChoose }: HeroPickScrollProps) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const candidates = options.filter((option) => "index" in option);
  const picked = candidates.find(({ id, available }) => id === pickedId && available);
  const otherActions = options.filter((option) => "action" in option).reverse();

  return (
    <BannerShell
      title="招募"
      className="recruitment-shell"
      testid={T.heroPickScroll}
      headingAside={<span className="recruitment-city">{tileName}</span>}
      footer={
        <div className="recruitment-actions">
          {otherActions.map((option) => (
            <BannerButton
              key={option.id}
              disabled={!interactive || !option.available}
              testid={
                option.action === "seekBook" ? TESTIDS.actionButton("seek-book") : T.heroPickDecline
              }
              onClick={() => onChoose(option.id)}
            >
              {option.label}
            </BannerButton>
          ))}
          <BannerButton
            primary
            testid={TESTIDS.actionButton("recruit")}
            disabled={!interactive || picked === undefined}
            onClick={() => {
              if (picked !== undefined) onChoose(picked.id);
            }}
          >
            收为麾下
          </BannerButton>
        </div>
      }
    >
      {candidates.length === 0 ? (
        <p className="recruitment-empty">本次无可招募名将</p>
      ) : (
        <div className="recruitment-content">
          <div className="recruitment-options">
            {candidates.map(({ id, index, available, heroId, skillIds }) => (
              <SelectableFaceButton
                key={id}
                data-testid={T.heroPickOption(index)}
                disabled={!interactive || !available}
                aria-pressed={picked?.id === id}
                className="recruitment-option"
                onClick={() => setPickedId(pickedId === id ? null : id)}
              >
                <MatchHeroCardFace heroId={heroId} size="detail" />
                <span className="recruitment-grants">
                  {skillIds.map((skillId) => (
                    <span key={skillId} data-skill={skillId}>
                      {skillById(skillId).name}
                    </span>
                  ))}
                </span>
              </SelectableFaceButton>
            ))}
          </div>
          {picked !== undefined && (
            <div className="recruitment-reading">
              <h3>{picked.label} · 技能池</h3>
              <dl>
                {heroById(picked.heroId).skillPool.map((id) => {
                  const { name, desc } = skillById(id);
                  return (
                    <div key={id} data-granted={picked.skillIds.includes(id) || undefined}>
                      <dt>{name}</dt>
                      <dd>{desc}</dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          )}
        </div>
      )}
      {options.map((option) =>
        !option.available ? (
          <p key={option.id} className="recruitment-empty">
            {option.reason}
          </p>
        ) : null,
      )}
    </BannerShell>
  );
}
