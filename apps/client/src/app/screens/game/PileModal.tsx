// 手册的只读详情弹层。
import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { TESTIDS } from "./testids";

interface PileShellProps {
  title: string;
  seal: string;
  sub: string;
  headerAside?: ReactNode;
  testid: string;
  onClose: () => void;
  children: ReactNode;
}

export function PileShell({
  title,
  seal,
  sub,
  headerAside,
  testid,
  onClose,
  children,
}: PileShellProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-testid={testid}
        /* 打开只读详情时保留入口焦点。 */
        initialFocus={false}
        className="pile-modal"
      >
        <DialogDragHandle className="pile-head" testid={TESTIDS.modalDragHandle}>
          <div>
            <DialogTitle className="pile-title">
              {title}
              <span className="pile-seal" aria-hidden="true">
                {seal}
              </span>
            </DialogTitle>
            <div className="pile-sub">{sub}</div>
          </div>
          {headerAside}
          <RoundClose testid={TESTIDS.modalClose} />
        </DialogDragHandle>
        <ScrollArea className="pile-body" data-testid={TESTIDS.modalScrollBody}>
          {children}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
