// 组件收口：沿用 ui/dialog、首页工具钮和 Base UI Button。
import { Button } from "@base-ui/react/button";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { VERSION } from "../../../version";
import { HOME_TID } from "./testids";

type Release = { version: string; bytes: number };
type Update =
  | { phase: "closed" | "checking" | "current" }
  | { phase: "failed"; message: string }
  | { phase: "available" | "installing"; release: Release }
  | { phase: "downloading"; release: Release; percent: number }
  | { phase: "ready"; release: Release; error: string | null };

function errorMessage(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error)
    return String(error.message);
  return String(error);
}

export function ClientUpdate() {
  const [update, setUpdate] = useState<Update>({ phase: "closed" });
  // 关闭或离开首页后，迟到的下载回执不能再唤起安装器。
  const session = useRef(0);
  useEffect(
    () => () => {
      session.current++;
    },
    [],
  );

  const check = async () => {
    const id = ++session.current;
    setUpdate({ phase: "checking" });
    try {
      const release = await invoke<Release & { newer: boolean }>("plugin:client-update|check");
      if (session.current === id) {
        setUpdate(release.newer ? { phase: "available", release } : { phase: "current" });
      }
    } catch (error) {
      if (session.current === id) setUpdate({ phase: "failed", message: errorMessage(error) });
    }
  };

  const install = async (release: Release) => {
    const id = session.current;
    setUpdate({ phase: "installing", release });
    try {
      await invoke("plugin:client-update|install");
      if (session.current === id) setUpdate({ phase: "ready", release, error: null });
    } catch (error) {
      if (session.current === id)
        setUpdate({ phase: "ready", release, error: errorMessage(error) });
    }
  };

  const download = async (release: Release) => {
    const id = session.current;
    setUpdate({ phase: "downloading", release, percent: 0 });
    try {
      const progress = new Channel<number>((percent) => {
        if (session.current === id) {
          setUpdate((current) =>
            current.phase === "downloading" ? { ...current, percent } : current,
          );
        }
      });
      await invoke("plugin:client-update|download", {
        version: release.version,
        bytes: release.bytes,
        progress,
      });
      if (session.current !== id) return;
      if (document.hidden) setUpdate({ phase: "ready", release, error: null });
      else await install(release);
    } catch (error) {
      if (session.current === id) setUpdate({ phase: "failed", message: errorMessage(error) });
    }
  };

  const close = async () => {
    const id = ++session.current;
    setUpdate({ phase: "closed" });
    if (update.phase !== "downloading") return;
    try {
      await invoke("plugin:client-update|cancel");
    } catch (error) {
      if (session.current === id) setUpdate({ phase: "failed", message: errorMessage(error) });
    }
  };

  return (
    <>
      <Button
        data-testid={HOME_TID.checkUpdate}
        aria-haspopup="dialog"
        className="home-tool"
        onClick={check}
      >
        检查更新
      </Button>
      <Dialog
        open={update.phase !== "closed"}
        onOpenChange={(open) => {
          if (!open) void close();
        }}
      >
        <DialogContent initialFocus={false} className="w-[min(92vw,400px)] gap-3 px-5 pt-3 pb-4">
          <DialogDragHandle aria-hidden="true" className="absolute inset-x-0 top-0 h-11" />
          <DialogTitle data-dialog-heading className="min-h-10 shrink-0 pr-12">
            检查更新
          </DialogTitle>
          <div className="grid min-h-0 gap-2 overflow-y-auto font-wenkai text-sm tabular-nums [overflow-wrap:anywhere]">
            <p className="text-paper-dim">当前版本 v{VERSION}</p>
            {"release" in update && (
              <p className="text-base text-gold">
                新版本 v{update.release.version} · {(update.release.bytes / 1_000_000).toFixed(1)}{" "}
                MB
              </p>
            )}
            <div role="status">
              {update.phase === "checking" && "正在检查更新…"}
              {update.phase === "current" && "无需更新"}
              {update.phase === "available" &&
                "下载完成后将打开系统安装器。首次更新如需授权，请允许「群雄逐鹿」安装应用后返回。"}
              {update.phase === "downloading" && (
                <>
                  <p>
                    {update.percent === 100 ? "正在校验安装包…" : `正在下载 ${update.percent}%`}
                  </p>
                  <progress
                    className="w-full accent-gold"
                    aria-label="下载进度"
                    value={update.percent}
                    max={100}
                  />
                </>
              )}
              {update.phase === "installing" && "请按系统提示授权或确认安装。"}
              {update.phase === "ready" && update.error === null && "安装包已就绪，可继续安装。"}
            </div>
            {update.phase === "failed" && (
              <p role="alert" className="text-danger">
                {update.message}
              </p>
            )}
            {update.phase === "ready" && update.error !== null && (
              <p role="alert" className="text-danger">
                {update.error}
              </p>
            )}
          </div>
          <div className="flex shrink-0 justify-end gap-2 border-t border-[var(--hairline)] pt-3 font-brush">
            <DialogClose
              data-testid={HOME_TID.updateClose}
              className="note-btn min-h-10 rounded px-4"
            >
              {update.phase === "downloading" ? "取消下载" : "关闭"}
            </DialogClose>
            {update.phase === "failed" && (
              <Button className="ink-btn min-h-11 rounded px-4" onClick={check}>
                重新检查
              </Button>
            )}
            {update.phase === "available" && (
              <Button
                data-testid={HOME_TID.updateDownload}
                className="ink-btn min-h-11 rounded px-4"
                onClick={() => download(update.release)}
              >
                下载并安装
              </Button>
            )}
            {update.phase === "ready" && (
              <Button
                data-testid={HOME_TID.updateInstall}
                className="ink-btn min-h-11 rounded px-4"
                onClick={() => install(update.release)}
              >
                继续安装
              </Button>
            )}
          </div>
          <RoundClose />
        </DialogContent>
      </Dialog>
    </>
  );
}
