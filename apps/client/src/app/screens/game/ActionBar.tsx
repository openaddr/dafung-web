// 组件收口：拍板按钮使用 TargetActionButton。
import { useId } from "react";
import { useStore } from "zustand";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import type { ChoiceOption } from "@dafung/core/engine/choices";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import type { JinnangScope } from "./jinnang-targets";
import { heldCardAction } from "./jinnang-play";
import type { RackPreviewStore } from "./use-hand-rack-gesture";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";
import "./hand-rack.css";
import "./stacked-hand.css";

export interface PrimaryAction {
  label: string;
  variant: "commit" | "primary";
}

interface ActionBarProps {
  preview: RackPreviewStore;
  targeting: boolean;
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
export function JinnangReading({ cardId, describedBy }: { cardId: string; describedBy?: string }) {
  const card = jinnangCardOf(cardId);
  return (
    <div
      key={cardId}
      className="match-card-reading"
      data-testid={TESTIDS.selectedJinnangText}
      role="region"
      aria-label={`${card.id}牌文`}
      aria-describedby={describedBy}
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

function ScopeObjects({ scope }: { scope: JinnangScope }) {
  if (scope.objects.length === 0) return null;
  return (
    <div className="match-scope-objects" role="group" aria-label={scope.label}>
      {scope.objects.map(({ id, player, city }) => {
        const color = playerSealPaint(player.colorIndex);
        return (
          <span key={id}>
            <span
              className="match-actor"
              style={{ backgroundColor: rgba(color.fill), color: rgba(color.ink) }}
            >
              {player.guohao}
            </span>
            {city}
          </span>
        );
      })}
    </div>
  );
}

export function JinnangTargetReading({
  cardId,
  handIndex,
  detail,
  scope,
}: {
  cardId: string;
  handIndex: number;
  detail?: string;
  scope?: JinnangScope;
}) {
  return (
    <div className="match-target-card">
      <MatchJinnangCardFace
        cardId={cardId}
        size="detail"
        data-testid={TESTIDS.jinnangTargetCard}
        data-hand-index={handIndex}
        role="group"
        aria-label={cardId}
      />
      <div className="match-target-card-copy">
        <div role="status" className="match-target-summary">
          {detail !== undefined && <span>{detail}</span>}
          {scope && (
            <>
              <span>{scope.summary}</span>
              <ScopeObjects scope={scope} />
            </>
          )}
        </div>
        <JinnangReading cardId={cardId} />
      </div>
    </div>
  );
}

interface ReadingProps {
  detail?: string;
  readingCardId?: string;
  scope?: JinnangScope;
}

export function HandReading({
  preview,
  readCard,
}: {
  preview: RackPreviewStore;
  readCard: (held: ChoiceOption | undefined) => (ReadingProps & { handIndex?: number }) | null;
}) {
  const held = useStore(preview, ({ card }) => card?.option);
  const reading = readCard(held);
  return reading === null ? null : <ActionReading key={reading.handIndex} {...reading} />;
}

export function ReactionReading({
  preview,
  selected,
}: {
  preview: RackPreviewStore;
  selected: string | undefined;
}) {
  const cardId = useStore(preview, ({ card }) => (card === null ? selected : card.cardId));
  return cardId === undefined ? null : <JinnangReading cardId={cardId} />;
}

export function ActionReading({ detail, readingCardId, scope }: ReadingProps) {
  const summaryId = useId();
  const facts = (
    <>
      {detail !== undefined && <ActionDetail detail={detail} />}
      {scope && <ScopeObjects scope={scope} />}
    </>
  );
  if (readingCardId === undefined) return <div className="match-card-action-reading">{facts}</div>;
  return (
    <div className="match-card-action-reading">
      <div className="match-card-subject" id={summaryId}>
        <span aria-hidden="true">{readingCardId}</span>
        {scope?.summary !== undefined && <span>{scope.summary}</span>}
        {facts}
      </div>
      <JinnangReading
        cardId={readingCardId}
        describedBy={detail !== undefined || scope !== undefined ? summaryId : undefined}
      />
    </div>
  );
}

/** 切走时不能盲提交，原位只提供回到草选的操作。 */
export function ReturnToDraft({
  tab,
  onReturn,
}: {
  tab: "jinnang" | "skills";
  onReturn: () => void;
}) {
  const touch = useButtonTouch(tab);
  return (
    <div className="match-card-actions">
      <div className="match-card-action-buttons">
        <TargetActionButton
          {...touch}
          variant="primary"
          data-testid={TESTIDS.actionbarReturn}
          onClick={onReturn}
        >
          {tab === "jinnang" ? "返回锦囊" : "返回技能"}
        </TargetActionButton>
      </div>
    </div>
  );
}

export function ActionBar({
  preview,
  targeting,
  primaryAction,
  cancelLabel,
  canConfirm,
  canCancel,
  canPass,
  onPlay,
  onPass,
  onCancel,
}: ActionBarProps) {
  const held = useStore(preview, ({ card }) => card?.option);
  if (held !== undefined) {
    primaryAction = heldCardAction(held);
    cancelLabel = "取消";
    canConfirm = false;
    canCancel = false;
  }
  const touch = useButtonTouch(primaryAction === null ? canPass : canConfirm);
  return (
    <div data-testid={TESTIDS.actionbar} className="match-card-actions">
      <div className="match-card-action-buttons">
        {cancelLabel !== undefined && (
          <TargetActionButton
            {...touch}
            data-testid={TESTIDS.actionbarCancel}
            disabled={!canCancel}
            onClick={onCancel}
          >
            {cancelLabel}
          </TargetActionButton>
        )}
        {primaryAction === null ? (
          <TargetActionButton
            key="pass"
            {...touch}
            variant="commit"
            data-testid={TESTIDS.actionbarPass}
            disabled={!canPass}
            onClick={onPass}
          >
            结束出牌
          </TargetActionButton>
        ) : (
          <TargetActionButton
            {...touch}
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
