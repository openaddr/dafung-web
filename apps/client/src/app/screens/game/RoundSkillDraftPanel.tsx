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
import { TESTIDS } from "./testids";
import { SkillCandidateCards } from "./scroll/SkillCandidateCards";
import "./round-skill-draft.css";

export function RoundSkillDraftPanel({
  view,
  round,
  heldSkills,
  march,
  interactive,
  pending,
  onIntent,
  onDecisionVisibilityChange,
}: {
  view: RoundSkillDraftInteractionView;
  round: number;
  heldSkills: readonly HeldSkill[];
  march: ReactNode;
  interactive: boolean;
  pending: boolean;
  onIntent: (intent: SeatIntent) => void;
  onDecisionVisibilityChange: (visible: boolean) => void;
}) {
  const peek = useDialogPeekSurface(true);
  useDialogStackSlot(!peek.hidden, false, peek.minimize);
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
      aria-label="轮首选技"
      hidden={peek.hidden}
    >
      <header className="round-skill-draft-heading">
        {march !== null ? (
          <div role="status" aria-label="事件播报">
            {march}
          </div>
        ) : (
          <h2>
            轮首选技 <span>第 {round} 轮</span>
          </h2>
        )}
      </header>
      <ScrollArea className="round-skill-draft-body">
        <div ref={body}>
          <SkillCandidateCards
            cards={view.candidates.map(({ id }) => ({ skill: skillById(id) }))}
            selectedSkillId={view.selectedSkillId}
            interactive={interactive}
            onSelect={(skillId) => onIntent({ type: "selectRoundSkill", skillId })}
          />
        </div>
      </ScrollArea>
      <footer className="round-skill-draft-actions">
        {peek.minimize !== undefined && (
          <Button
            type="button"
            className="dialog-control"
            data-testid={TESTIDS.modalMinimize}
            aria-label="最小化轮首选技"
            onClick={peek.minimize}
          >
            <DialogControlIcon name="minus" />
          </Button>
        )}
        <Button
          type="button"
          className="note-btn"
          data-testid={TESTIDS.roundSkillHeld}
          aria-haspopup="dialog"
          disabled={!interactive || heldSkills.length === 0}
          onClick={(event) =>
            setHeldOrigin(
              captureSkillCardReadingOrigin(event.currentTarget, { scrollFrom: body.current! }),
            )
          }
        >
          已持有{" "}
          <span className="round-skill-draft-held-count">
            {heldSkills.length}/{HELD_SKILL_LIMIT}
          </span>
        </Button>
        <Button
          type="button"
          className="ink-btn"
          data-testid={TESTIDS.roundSkillConfirm}
          disabled={!interactive || view.selectedSkillId === null}
          {...confirm}
        >
          {pending ? "提交中…" : "确认习得"}
        </Button>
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
              aria-label="已持有技能"
              initialFocus={false}
              finalFocus={() => heldOrigin.trigger}
            >
              <header className="round-skill-held-heading">
                <DialogTitle className="round-skill-held-title">已持有技能</DialogTitle>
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
