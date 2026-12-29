// 组件收口:复用水墨 Dialog、ScrollArea、Base UI Button 和系统文件选择器。
import { Button } from "@base-ui/react/button";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import {
  soundAssetUrl,
  soundClipGain,
  soundClipsFor,
  soundClipUrl,
  type SoundEvent,
} from "@app/fx/sound-clips";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { Sym } from "@app/screens/shared/Sym";
import {
  addSoundCandidates,
  loadSoundCandidates,
  removeSoundCandidate,
  type LocalSoundCandidate,
} from "./sound-candidates";
import { localCandidateVolume, type SoundRow } from "./sound-catalog";
import { SOUND_TID } from "./testids";
import { useSoundAudition } from "./use-sound-audition";

export function SoundCandidatesDialog({
  event,
  row,
  onClose,
}: {
  event: SoundEvent;
  row: SoundRow;
  onClose: () => void;
}) {
  const audition = useSoundAudition();
  const fileInput = useRef<HTMLInputElement>(null);
  const [local, setLocal] = useState<LocalSoundCandidate[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadSoundCandidates(event)
      .then(
        (entries) => {
          if (active) setLocal(entries);
        },
        (cause: unknown) => {
          const detail = cause instanceof Error ? cause.message : String(cause);
          if (active) setError("读取本机音频失败。" + detail);
        },
      )
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [event]);

  async function changeLocal(update: () => Promise<LocalSoundCandidate[]>) {
    setError(null);
    setPending(true);
    try {
      setLocal(await update());
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setError("本机音频更新失败。" + detail);
    } finally {
      setPending(false);
    }
  }

  function selectFiles({ currentTarget }: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(currentTarget.files!);
    currentTarget.value = "";
    if (files.length === 0) return;
    void changeLocal(() => addSoundCandidates(event, files));
  }

  const choices = [
    ...soundClipsFor(event).map((clip, index, clips) => ({
      key: "match-" + (index + 1),
      label: clips.length > 1 ? "对局成品 " + (index + 1) : "对局成品",
      source: { media: soundClipUrl(clip), volume: soundClipGain(clip) },
    })),
    ...(row.recordings ?? []).map(({ file, label, volume }) => ({
      key: file,
      label,
      source: { media: soundAssetUrl(file), volume },
    })),
    ...local.map((file) => ({ key: "file-" + file.id, label: file.name, source: file })),
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sound-candidates-panel" initialFocus={false}>
        <DialogDragHandle className="sound-audition-header">
          <DialogTitle>{row.label}</DialogTitle>
          <RoundClose testid={SOUND_TID.candidatesClose} />
        </DialogDragHandle>
        {audition.error !== null && (
          <p role="alert" className="sound-audition-error">
            {audition.error}
          </p>
        )}
        <ScrollArea className="min-h-0 flex-1">
          <ul className="sound-candidate-rows">
            {choices.map(({ key, label, source }) => {
              const active = audition.playing === key;
              const localFile = "bytes" in source;
              return (
                <li key={key} className="sound-audition-entry">
                  <Button
                    className="sound-audition-row note-btn"
                    data-testid={SOUND_TID.candidatePlay(key)}
                    aria-label={"试听 " + label}
                    aria-pressed={active}
                    onClick={() =>
                      audition.play(
                        event,
                        label,
                        key,
                        localFile
                          ? {
                              media: new Blob([source.bytes], { type: source.type }),
                              volume: localCandidateVolume(event),
                            }
                          : source,
                      )
                    }
                  >
                    <span className="sound-audition-icon">
                      <Sym name={active ? "stop" : "play"} size={13} />
                    </span>
                    <span className="sound-audition-label">{label}</span>
                  </Button>
                  {localFile && (
                    <Button
                      className="sound-audition-action note-btn"
                      aria-label={"移除 " + label}
                      data-testid={SOUND_TID.removeCandidate(key)}
                      disabled={pending}
                      onClick={() => {
                        if (active) audition.stop();
                        void changeLocal(() => removeSoundCandidate(event, source.id));
                      }}
                    >
                      移除
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </ScrollArea>
        {error !== null && (
          <p role="alert" className="sound-audition-error">
            {error}
          </p>
        )}
        <div className="sound-candidates-footer">
          <Button
            className="sound-audition-action note-btn"
            disabled={pending}
            onClick={() => fileInput.current!.click()}
          >
            {pending ? "正在读取或保存…" : "添加本机音频"}
          </Button>
          <input
            ref={fileInput}
            hidden
            type="file"
            multiple
            accept="audio/*,.mp3,.ogg,.wav,.m4a,.aac,.flac,.opus"
            data-testid={SOUND_TID.candidateFile}
            onChange={selectFiles}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
