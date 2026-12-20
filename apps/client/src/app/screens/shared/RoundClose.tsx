import { DialogClose } from "@app/components/ui/dialog";
import { DialogControlIcon, useDialogButtonTouch } from "@app/components/ui/dialog-controls";

export function RoundClose({ testid }: { testid?: string }) {
  const touch = useDialogButtonTouch();
  return (
    <DialogClose {...touch} data-testid={testid} aria-label="关闭" className="dialog-control">
      <DialogControlIcon name="close" />
    </DialogClose>
  );
}
