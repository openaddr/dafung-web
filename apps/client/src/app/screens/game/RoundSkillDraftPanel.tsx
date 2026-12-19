// 组件收口：右栏操作复用 Base UI 按钮和最小化栈，持有查阅复用 Dialog 与技能页。
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import {
  captureSkillCardReadingOrigin,
  type SkillCardReadingOrigin,
} from "@app/components/card/skill-card-reading-origin";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import {
  DialogPeekInspection,
  useDialogPeekSurface,
  useDialogStackSlot,
} from "@app/hooks/dialog-stack";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import { RoundClose } from "@app/screens/shared/RoundClose";
import type {
  SeatIntent,
  RoundSkillDraftInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import { HELD_SKILL_LIMIT, type HeldSkill } from "@dafung/core/engine/held-skills";
import { skillById } from "@dafung/core/engine/skills";
import { SkillResourcePanel } from "./SkillResourcePanel";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";
import { SkillCandidateCards } from "./scroll/SkillCandidateCards";
import "./round-skill-draft.css";

export function RoundSkillDraftPanel({
  view,
  round,
  heldSkills,
  status,
  interactive,
  pending,
  onIntent,
  onDecisionVisibilityChange,
}: {
  view: RoundSkillDraftInteractionView;
  round: number;
  heldSkills: readonly HeldSkill[];
  status: ReactNode;
  interactive: boolean;
  pending: boolean;
  onIntent: (intent: SeatIntent) => void;
  onDecisionVisibilityChange: (visible: boolean) => void;
}) {
  const peek = useDialogPeekSurface(true);
  const { selectedSkillId } = view;
  useDialogStackSlot(
    !peek.hidden,
    false,
    interactive && selectedSkillId !== null
      ? () => onIntent({ type: "selectRoundSkill", skillId: selectedSkillId })
      : peek.minimize,
  );
  useLayoutEffect(() => {
    onDecisionVisibilityChange(!peek.hidden && interactive);
  }, [onDecisionVisibilityChange, peek.hidden, interactive]);
  const confirm = useTapOrLongPress({ onTap: () => onIntent({ type: "confirm" }) });
  const body = useRef<HTMLDivElement>(null);
  const [heldOrigin, setHeldOrigin] = useState<SkillCardReadingOrigin | null>(null);
  const closeHeldSkills = () => {
    heldOrigin!.restoreScroll();
    setHeldOrigin(null);
  };

  return (
    <section
      ref={peek.element}
      className="round-skill-draft-panel"
      data-testid={TESTIDS.roundSkillDraft}
      aria-label="选择技能"
      hidden={peek.hidden}
    >
      <ScrollArea className="round-skill-draft-body" role="group" aria-label="新技能">
        <div ref={body} className="round-skill-draft-copy">
          {status !== null && (
            <div role="status" aria-label="事件播报">
              {status}
            </div>
          )}
          <SkillCandidateCards
            cards={view.candidates.map(({ id }) => ({ skill: skillById(id) }))}
            selectedSkillId={selectedSkillId}
            interactive={interactive}
            onSelect={(skillId) => onIntent({ type: "selectRoundSkill", skillId })}
          />
        </div>
      </ScrollArea>
      <footer className="round-skill-draft-actions match-card-action-buttons">
        {peek.minimize !== undefined && (
          <Button
            type="button"
            className="dialog-control"
            data-testid={TESTIDS.modalMinimize}
            aria-label="最小化选择技能"
            onClick={peek.minimize}
          >
            <DialogControlIcon name="minus" />
          </Button>
        )}
        <TargetActionButton
          className="round-skill-draft-held"
          data-testid={TESTIDS.roundSkillHeld}
          aria-haspopup="dialog"
          disabled={!interactive || heldSkills.length === 0}
          onClick={(event) =>
            setHeldOrigin(
              captureSkillCardReadingOrigin(event.currentTarget, { scrollFrom: body.current! }),
            )
          }
        >
          已有技能{" "}
          <span className="round-skill-draft-held-count">
            {heldSkills.length}/{HELD_SKILL_LIMIT}
          </span>
        </TargetActionButton>
        <TargetActionButton
          variant="commit"
          data-testid={TESTIDS.roundSkillConfirm}
          disabled={!interactive || pending || selectedSkillId === null}
          {...confirm}
        >
          确认习得
        </TargetActionButton>
      </footer>
      {heldOrigin !== null && (
        <DialogPeekInspection.Provider value={closeHeldSkills}>
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) closeHeldSkills();
            }}
          >
            <DialogContent
              className="round-skill-held-inspection"
              aria-label="已有技能"
              initialFocus={false}
              finalFocus={() => heldOrigin.trigger}
            >
              <header className="round-skill-held-heading">
                <DialogTitle className="round-skill-held-title">已有技能</DialogTitle>
                <RoundClose testid={TESTIDS.modalClose} />
              </header>
              <ScrollArea className="round-skill-held-body">
                <SkillResourcePanel heldSkills={heldSkills} round={round} readOnly />
              </ScrollArea>
            </DialogContent>
          </Dialog>
        </DialogPeekInspection.Provider>
      )}
    </section>
  );
}
