// 组件收口：BannerShell 与 BannerButton 承接拍板，整张候选卡复用 SelectableFaceButton。
import { MatchHeroCardFace } from "@app/components/card/MatchHeroCardFace";
import { SelectableFaceButton } from "@app/components/card/SelectableFaceButton";
import { heroById } from "@dafung/core/engine/heroes";
import { skillById } from "@dafung/core/engine/skills";
import type {
  RecruitmentInteractionView,
  SeatIntent,
} from "@dafung/core/protocol/seat-interaction";
import { TESTIDS } from "../testids";
import { BannerButton, BannerShell } from "./BannerShell";
import { SCROLL_TESTIDS as T } from "./testids";
import "./recruitment-scroll.css";

interface HeroPickScrollProps {
  sourceLabel: string;
  view: RecruitmentInteractionView;
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}

export function HeroPickScroll({
  sourceLabel,
  view: { options, selectedCandidate, canConfirm },
  interactive,
  onIntent,
}: HeroPickScrollProps) {
  const candidates = options.filter((option) => "index" in option);
  const otherActions = options.filter((option) => "action" in option).reverse();

  return (
    <BannerShell
      title="招募"
      className="recruitment-shell"
      testid={T.heroPickScroll}
      headingAside={<span className="recruitment-city">{sourceLabel}</span>}
      footer={
        <div className="recruitment-actions">
          {otherActions.map((option) => (
            <BannerButton
              key={option.id}
              disabled={!interactive || !option.available}
              testid={
                option.action === "seekBook" ? TESTIDS.actionButton("seek-book") : T.heroPickDecline
              }
              onClick={() => onIntent({ type: "chooseRecruitment", optionId: option.id })}
            >
              {option.label}
            </BannerButton>
          ))}
          <BannerButton
            primary
            testid={TESTIDS.actionButton("recruit")}
            disabled={!interactive || !canConfirm}
            onClick={() => onIntent({ type: "confirm" })}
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
                aria-pressed={selectedCandidate?.id === id}
                className="recruitment-option"
                onClick={() => onIntent({ type: "selectRecruitment", optionId: id })}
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
          {selectedCandidate !== null && (
            <div className="recruitment-reading">
              <h3>{selectedCandidate.label} · 技能池</h3>
              <dl>
                {heroById(selectedCandidate.heroId).skillPool.map((id) => {
                  const { name, desc } = skillById(id);
                  return (
                    <div
                      key={id}
                      data-granted={selectedCandidate.skillIds.includes(id) || undefined}
                    >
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
