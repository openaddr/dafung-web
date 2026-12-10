// 组件收口:水墨 Dialog、ScrollArea、Slider 和 Base UI Button，文件交由系统选择器。
import { Button } from "@base-ui/react/button";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { Slider } from "@app/components/ui/slider";
import type { SoundEvent } from "@app/fx/sound-clips";
import { defaultSoundTuning, type SoundTuning, type SoundTuningStore } from "@app/fx/sound-tuning";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { SOUND_TID } from "./testids";
import { useSoundAudition } from "./use-sound-audition";

const AUDIO_FILES = /\.(?:aac|flac|m4a|mp3|ogg|opus|wav)$/i;

export function SoundTuningDialog({
  event,
  label,
  store,
  onClose,
}: {
  event: SoundEvent;
  label: string;
  store: SoundTuningStore;
  onClose: () => void;
}) {
  const defaultTuning = defaultSoundTuning(event);
  const [saved, setSaved] = useState<SoundTuning | null>(null);
  const [draft, setDraft] = useState<SoundTuning | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const audition = useSoundAudition();

  useEffect(() => {
    let active = true;
    void store.restore().then(
      () => {
        if (!active) return;
        const value = store.get(event);
        setSaved(value);
        setDraft(value ?? defaultSoundTuning(event));
      },
      (cause: unknown) => {
        if (active) setError("本机音效设置读取失败。" + String(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [event, store]);

  const selectFile = async ({ currentTarget }: ChangeEvent<HTMLInputElement>) => {
    const file = currentTarget.files?.item(0);
    currentTarget.value = "";
    if (file == null) return;
    audition.stop();
    audition.clearError();
    setError(null);
    if (file.size === 0 || (!file.type.startsWith("audio/") && !AUDIO_FILES.test(file.name))) {
      setError("请选择可用的音频文件。");
      return;
    }
    setPending(true);
    try {
      const bytes = await file.arrayBuffer();
      setDraft((value) => value && { ...value, file: { name: file.name, type: file.type, bytes } });
    } catch (cause: unknown) {
      setError("无法读取所选音频。" + String(cause));
    } finally {
      setPending(false);
    }
  };

  const apply = async (value: SoundTuning | null) => {
    audition.stop();
    audition.clearError();
    setError(null);
    setPending(true);
    try {
      await store.save(event, value);
      onClose();
    } catch (cause: unknown) {
      setError("音效设置保存失败。" + String(cause));
    } finally {
      setPending(false);
    }
  };

  const message = error ?? audition.error;
  const applied = saved ?? defaultTuning;
  const edited = draft !== null && (draft.volume !== applied.volume || draft.file !== applied.file);

  return (
    <DialogPeekInspection.Provider value={onClose}>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          data-testid={SOUND_TID.tuningDialog}
          className="sound-tuning-panel"
          initialFocus={false}
        >
          <header className="sound-audition-header" data-dialog-heading>
            <DialogTitle>{label}</DialogTitle>
            <RoundClose />
          </header>
          {message !== null && (
            <p role="alert" className="sound-audition-error">
              {message}
            </p>
          )}
          {draft === null ? (
            message === null && (
              <p role="status" className="sound-audition-error">
                正在读取音效设置…
              </p>
            )
          ) : (
            <>
              <ScrollArea className="min-h-0 flex-1">
                <div className="sound-tuning-fields">
                  <div className="sound-tuning-source">
                    <span className="sound-tuning-file">
                      {draft.file === null ? "内置音效" : draft.file.name}
                    </span>
                    <Button
                      className="sound-audition-adjust note-btn"
                      disabled={pending}
                      onClick={() => fileInput.current!.click()}
                    >
                      选择本机音频
                    </Button>
                    <input
                      ref={fileInput}
                      hidden
                      type="file"
                      accept="audio/*,.mp3,.ogg,.wav,.m4a,.aac,.flac,.opus"
                      data-testid={SOUND_TID.tuningFile}
                      onChange={selectFile}
                    />
                  </div>
                  <div className="sound-tuning-volume">
                    <span aria-hidden="true">音量</span>
                    <Slider
                      data-testid={SOUND_TID.tuningVolume}
                      label={label + "音量"}
                      value={draft.volume}
                      disabled={pending}
                      onValueChange={(volume) => {
                        if (audition.playing === "adjusted") audition.stop();
                        setDraft({ ...draft, volume });
                      }}
                    />
                    <span className="sound-tuning-value">{draft.volume}%</span>
                  </div>
                  <div className="sound-tuning-actions">
                    <Button
                      data-testid={SOUND_TID.tuningOriginal}
                      className="sound-audition-adjust note-btn"
                      disabled={pending}
                      aria-pressed={audition.playing === "original"}
                      onClick={() => audition.play(event, label, "original", null)}
                    >
                      {audition.playing === "original" ? "停止原声" : "试听原声"}
                    </Button>
                    <Button
                      data-testid={SOUND_TID.tuningPreview}
                      className="sound-audition-adjust note-btn"
                      disabled={pending}
                      aria-pressed={audition.playing === "adjusted"}
                      onClick={() => audition.play(event, label, "adjusted", draft)}
                    >
                      {audition.playing === "adjusted" ? "停止试听" : "试听调整"}
                    </Button>
                  </div>
                </div>
              </ScrollArea>
              <div className="sound-tuning-actions sound-tuning-footer">
                <Button
                  data-testid={SOUND_TID.tuningReset}
                  className="sound-audition-adjust note-btn"
                  disabled={pending || (saved === null && !edited)}
                  onClick={() => void apply(null)}
                >
                  恢复默认
                </Button>
                <Button
                  data-testid={SOUND_TID.tuningApply}
                  className="sound-tuning-apply note-btn"
                  disabled={pending || !edited}
                  onClick={() => void apply(draft)}
                >
                  应用
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </DialogPeekInspection.Provider>
  );
}
