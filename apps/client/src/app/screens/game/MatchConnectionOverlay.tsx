import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { useDialogStackSlot } from "@app/hooks/dialog-stack";
import { useNetStore } from "@app/store/netStore";
import { TESTIDS } from "./testids";
import "./match-connection-overlay.css";

function keepConnectionOpen() {}

export function MatchConnectionOverlay({
  onReconnect,
  onExit,
}: {
  onReconnect: () => void;
  onExit: () => void;
}) {
  const connection = useNetStore((state) => state.connection);
  const failure = useNetStore((state) => state.connectionFailure);
  const retryable = connection === "gaveUp" || connection === "failed";
  useDialogStackSlot(true, true, keepConnectionOpen);

  if (connection === "failed" && failure === null) throw new Error("连接失败缺少原因");
  const message =
    connection === "failed" ? failure : retryable ? "自动重连已耗尽" : "正在重新连接…";

  return (
    <Dialog.Root open disablePointerDismissal onOpenChange={(_, details) => details.cancel()}>
      <Dialog.Portal>
        <Dialog.Popup
          className="match-connection-overlay fixed inset-0 z-60"
          data-testid={TESTIDS.connectionBanner}
          aria-modal="true"
          initialFocus={false}
        >
          <div className="match-connection-status">
            {!retryable && <span className="match-connection-spinner" aria-hidden="true" />}
            <Dialog.Title role="status">{message}</Dialog.Title>
            {retryable && (
              <div className="flex flex-wrap justify-center gap-3">
                <Button
                  data-testid={TESTIDS.connectionRetry}
                  onClick={onReconnect}
                  className="ink-btn min-h-(--touch-primary) px-3 font-brush"
                >
                  重新连接
                </Button>
                <Button
                  data-testid={TESTIDS.connectionExit}
                  onClick={onExit}
                  className="note-btn min-h-(--touch-target) px-3 font-brush"
                >
                  返回首页
                </Button>
              </div>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
