// 组件收口：技能查阅复用 Dialog、ScrollArea 和题头关闭钮。
import type { ComponentProps } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { SkillCardDetails, type SkillCardDetailsProps } from "./SkillCardDetails";
import "./skill-card-inspection.css";

interface SkillCardInspectionProps extends SkillCardDetailsProps {
  open: boolean;
  onClose: () => void;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
  testid?: string;
}

export function SkillCardInspection({
  open,
  onClose,
  finalFocus,
  testid,
  ...details
}: SkillCardInspectionProps) {
  return (
    <DialogPeekInspection.Provider value={onClose}>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
      >
        <DialogContent
          data-testid={testid}
          className="skill-card-inspection"
          aria-label={details.skill.name}
          initialFocus={false}
          finalFocus={finalFocus}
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
