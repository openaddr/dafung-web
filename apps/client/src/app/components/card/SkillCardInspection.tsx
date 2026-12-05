// 组件收口：技能查阅复用 Dialog、ScrollArea 和题头关闭钮。
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { SkillCardDetails, type SkillCardDetailsProps } from "./SkillCardDetails";
import type { SkillCardReadingOrigin } from "./skill-card-reading-origin";
import "./skill-card-inspection.css";

interface SkillCardInspectionProps extends SkillCardDetailsProps {
  open: boolean;
  onClose: () => void;
  origin: SkillCardReadingOrigin;
  testid?: string;
}

export function SkillCardInspection({
  open,
  onClose,
  origin,
  testid,
  ...details
}: SkillCardInspectionProps) {
  const close = () => {
    origin.restoreScroll();
    onClose();
  };
  return (
    <DialogPeekInspection.Provider value={close}>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) close();
        }}
      >
        <DialogContent
          data-testid={testid}
          className="skill-card-inspection"
          aria-label={details.skill.name}
          initialFocus={false}
          finalFocus={() => origin.trigger}
        >
          <header className="skill-card-inspection-heading">
            <DialogTitle className="skill-card-inspection-title">{details.skill.name}</DialogTitle>
            <RoundClose />
          </header>
          <ScrollArea className="skill-card-inspection-scroll">
            <div className="skill-card-inspection-reading">
              <SkillCardDetails {...details} />
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </DialogPeekInspection.Provider>
  );
}
