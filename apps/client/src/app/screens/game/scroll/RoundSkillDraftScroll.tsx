// 组件收口：确认沿用 BannerShell，已持有技能查阅复用 Dialog 和技能页。
import { useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import {
  captureSkillCardReadingOrigin,
  type SkillCardReadingOrigin,
} from "@app/components/card/skill-card-reading-origin";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import type {
  SeatIntent,
  RoundSkillDraftInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import { HELD_SKILL_LIMIT, type HeldSkill } from "@dafung/core/engine/held-skills";
import { skillById } from "@dafung/core/engine/skills";
import { SkillResourcePanel } from "../SkillResourcePanel";
import { TESTIDS } from "../testids";
import { BannerButton, BannerShell } from "./BannerShell";
import { SkillCandidateCards } from "./SkillCandidateCards";
import "./round-skill-draft.css";

export function RoundSkillDraftScroll({
  view,
  round,
  heldSkills,
  interactive,
  onIntent,
}: {
  view: RoundSkillDraftInteractionView;
  round: number;
  heldSkills: readonly HeldSkill[];
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [heldOrigin, setHeldOrigin] = useState<SkillCardReadingOrigin | null>(null);
  const closeHeldSkills = () => {
    heldOrigin!.restoreScroll();
    setHeldOrigin(null);
  };

  return (
    <>
      <BannerShell
        title="轮首选技"
        className="round-skill-draft-scroll"
        headingAside={<span className="round-skill-draft-round">第 {round} 轮</span>}
        footer={
          <div className="round-skill-draft-actions">
            <Button
              type="button"
              className="note-btn round-skill-draft-held"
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
            <BannerButton
              primary
              disabled={!interactive || view.selectedSkillId === null}
              onClick={() => onIntent({ type: "confirm" })}
            >
              确认习得
            </BannerButton>
          </div>
        }
      >
        <div ref={body}>
          <SkillCandidateCards
            cards={view.candidates.map(({ id }) => ({ skill: skillById(id) }))}
            selectedSkillId={view.selectedSkillId}
            interactive={interactive}
            onSelect={(skillId) => onIntent({ type: "selectRoundSkill", skillId })}
          />
        </div>
      </BannerShell>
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
    </>
  );
}
