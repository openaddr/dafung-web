// 组件收口：拍板按钮使用 TargetActionButton。
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { SkillReading } from "./HeroResourcePanel";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";
import "./hand-rack.css";
import "./stacked-hand.css";

export interface PrimaryAction {
  label: string;
  variant: "commit" | "primary";
}

interface ActionBarProps {
  draftHidden: boolean;
  targeting: boolean;
  detail?: string;
  readingCardId?: string;
  targetCard?: { cardId: string; handIndex: number };
  skillCard?: { heroId: string; skillId: string };
  primaryAction: PrimaryAction | null;
  cancelLabel?: string;
  canConfirm: boolean;
  canCancel: boolean;
  canBack: boolean;
  canPass: boolean;
  onPlay: () => void;
  onPass: () => void;
  onCancel: () => void;
  onBack?: () => void;
}

/** 牌文跟随固定动作区，选牌时无需移动手牌行。 */
export function JinnangReading({ cardId }: { cardId: string }) {
  const card = jinnangCardOf(cardId);
  return (
    <div
      key={cardId}
      className="match-card-reading"
      data-testid={TESTIDS.selectedJinnangText}
      role="region"
      aria-label={`${card.id}牌文`}
      tabIndex={0}
    >
      {card.text}
    </div>
  );
}

export function ActionBar({
  draftHidden,
  targeting,
  detail,
  readingCardId,
  targetCard,
  skillCard,
  primaryAction,
  cancelLabel,
  canConfirm,
  canCancel,
  canBack,
  canPass,
  onPlay,
  onPass,
  onCancel,
  onBack,
}: ActionBarProps) {
  if (draftHidden) {
    return (
      <div data-testid={TESTIDS.actionbar} className="match-action-copy" role="status">
        出牌阶段
      </div>
    );
  }
  const status = detail !== undefined && (
    <div className="match-action-copy" role="status">
      <span>{detail}</span>
    </div>
  );
  const reading =
    skillCard !== undefined ? (
      <SkillReading {...skillCard} cooldownLeft={0}>
        {status}
      </SkillReading>
    ) : targetCard !== undefined ? (
      <div className="match-target-card">
        <MatchJinnangCardFace
          cardId={targetCard.cardId}
          size="detail"
          data-hand-index={targetCard.handIndex}
          role="group"
          aria-label={`${targetCard.cardId}，手牌第 ${targetCard.handIndex + 1} 张`}
        />
        <div className="match-target-card-copy">
          {status}
          <JinnangReading cardId={targetCard.cardId} />
        </div>
      </div>
    ) : readingCardId !== undefined ? (
      <>
        {status}
        <JinnangReading cardId={readingCardId} />
      </>
    ) : (
      status
    );
  return (
    <div data-testid={TESTIDS.actionbar} className="match-card-actions">
      {reading && <div className="match-card-action-reading">{reading}</div>}
      <div className="match-card-action-buttons">
        {onBack !== undefined && (
          <TargetActionButton
            data-testid={TESTIDS.actionbarPrevious}
            disabled={!canBack}
            onClick={onBack}
          >
            上一步
          </TargetActionButton>
        )}
        {cancelLabel !== undefined && (
          <TargetActionButton
            data-testid={TESTIDS.actionbarCancel}
            disabled={!canCancel}
            onClick={onCancel}
          >
            {cancelLabel}
          </TargetActionButton>
        )}
        {primaryAction === null ? (
          <TargetActionButton
            variant="commit"
            data-testid={TESTIDS.actionbarPass}
            disabled={!canPass}
            onClick={onPass}
          >
            结束出牌
          </TargetActionButton>
        ) : (
          <TargetActionButton
            variant={primaryAction.variant}
            data-testid={targeting ? TESTIDS.actionbarTarget : TESTIDS.actionbarPlay}
            disabled={!canConfirm}
            onClick={onPlay}
          >
            {primaryAction.label}
          </TargetActionButton>
        )}
      </div>
    </div>
  );
}
