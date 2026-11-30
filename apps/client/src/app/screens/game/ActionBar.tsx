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
  skillCard?: { heroId: string; skillId: string };
  primaryAction: PrimaryAction | null;
  cancelLabel?: string;
  canConfirm: boolean;
  canCancel: boolean;
  canPass: boolean;
  onPlay: () => void;
  onPass: () => void;
  onCancel: () => void;
}

/** 选牌、选目标和应答共用的锦囊全文。 */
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

function ActionDetail({ detail }: { detail: string }) {
  return (
    <div className="match-action-copy" role="status">
      <span>{detail}</span>
    </div>
  );
}

export function JinnangTargetReading({
  cardId,
  handIndex,
  detail,
}: {
  cardId: string;
  handIndex: number;
  detail?: string;
}) {
  return (
    <div className="match-target-card">
      <MatchJinnangCardFace
        cardId={cardId}
        size="detail"
        data-testid={TESTIDS.jinnangTargetCard}
        data-hand-index={handIndex}
        role="group"
        aria-label={`${cardId}，手牌第 ${handIndex + 1} 张`}
      />
      <div className="match-target-card-copy">
        <JinnangReading cardId={cardId} />
        {detail !== undefined && <ActionDetail detail={detail} />}
      </div>
    </div>
  );
}

export function ActionBar({
  draftHidden,
  targeting,
  detail,
  readingCardId,
  skillCard,
  primaryAction,
  cancelLabel,
  canConfirm,
  canCancel,
  canPass,
  onPlay,
  onPass,
  onCancel,
}: ActionBarProps) {
  if (draftHidden) {
    return (
      <div data-testid={TESTIDS.actionbar} className="match-action-copy" role="status">
        出牌阶段
      </div>
    );
  }
  const status = detail !== undefined && <ActionDetail detail={detail} />;
  const reading =
    skillCard !== undefined ? (
      <SkillReading {...skillCard} cooldownLeft={0}>
        {status}
      </SkillReading>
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
