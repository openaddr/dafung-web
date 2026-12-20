import { Button } from "@base-ui/react/button";
import { createContext, useContext } from "react";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { Sym } from "@app/screens/shared/Sym";
import { TESTIDS } from "@app/screens/game/testids";

// 暂收或被上层盖住时撤销旧按压。弹窗恢复后即使节点和落点未变，也需重新起按。
export const DialogControlsActive = createContext(true);

export function useDialogButtonTouch(scope: boolean | string | null = true) {
  const active = useContext(DialogControlsActive);
  return useButtonTouch(active ? scope : null);
}

export function DialogControlIcon({ name }: { name: "minus" | "close" }) {
  return (
    <span aria-hidden="true">
      <Sym name={name} size={16} />
    </span>
  );
}

export function DialogMinimize({ onClick }: { onClick: () => void }) {
  const touch = useDialogButtonTouch();
  return (
    <Button
      {...touch}
      type="button"
      className="dialog-control dialog-minimize"
      data-testid={TESTIDS.modalMinimize}
      aria-label="最小化弹窗"
      onClick={onClick}
    >
      <DialogControlIcon name="minus" />
    </Button>
  );
}
