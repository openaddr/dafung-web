// 组件收口:使用已有水墨 Dialog、ScrollArea 与 Base UI Button。
import { Button } from "@base-ui/react/button";
import { useId, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { useAudio } from "@app/fx/AudioProvider";
import type { SoundEvent } from "@app/fx/sound-clips";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { Sym } from "@app/screens/shared/Sym";
import { soundGroups } from "./sound-catalog";
import { SoundTuningDialog } from "./SoundTuningDialog";
import { SOUND_TID } from "./testids";
import { useSoundAudition } from "./use-sound-audition";
import "./sound-board.css";

function SoundBoard() {
  const id = useId();
  const tuning = useAudio()?.tuning;
  const audition = useSoundAudition(tuning?.get);
  const [editing, setEditing] = useState<{ event: SoundEvent; label: string } | null>(null);

  return (
    <>
      {audition.error !== null && (
        <p role="alert" data-testid={SOUND_TID.error} className="sound-audition-error">
          {audition.error}
        </p>
      )}
      <ScrollArea className="min-h-0 flex-1">
        <div className="sound-audition-groups">
          {soundGroups.map(({ key, label, rows }) => (
            <section key={key} aria-labelledby={`${id}-${key}`}>
              <h2 className="sound-audition-group-title" id={`${id}-${key}`}>
                {label}
              </h2>
              <ul className="sound-audition-rows">
                {rows.map(([event, row]) => {
                  const active = audition.playing === event;
                  const description = `${id}-${event}`;
                  return (
                    <li key={event} className="sound-audition-entry">
                      <Button
                        data-testid={SOUND_TID.play(event)}
                        aria-label={`试听 ${row.label}`}
                        aria-pressed={active}
                        aria-describedby={description}
                        onClick={() => audition.play(event, row.label)}
                        className="sound-audition-row note-btn"
                      >
                        <span className="sound-audition-icon">
                          <Sym name={active ? "stop" : "play"} size={13} />
                        </span>
                        <span className="sound-audition-copy">
                          <span className="sound-audition-label">{row.label}</span>
                          <span id={description} className="sound-audition-when">
                            {row.when}
                          </span>
                        </span>
                      </Button>
                      {tuning !== undefined && (
                        <Button
                          data-testid={SOUND_TID.tune(event)}
                          aria-label={"调整 " + row.label}
                          className="sound-audition-adjust note-btn"
                          onClick={() => {
                            audition.stop();
                            audition.clearError();
                            setEditing({ event, label: row.label });
                          }}
                        >
                          调整
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </ScrollArea>
      {tuning !== undefined && editing !== null && (
        <SoundTuningDialog
          event={editing.event}
          label={editing.label}
          store={tuning}
          onClose={() => setEditing((current) => (current === editing ? null : current))}
        />
      )}
    </>
  );
}

export function SoundMenu({ onClose }: { onClose: () => void }) {
  return (
    <DialogPeekInspection.Provider value={onClose}>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent data-testid={SOUND_TID.dialog} initialFocus={false} className="sound-menu">
          <DialogDragHandle className="sound-audition-header">
            <DialogTitle>音效试听</DialogTitle>
            <RoundClose testid={SOUND_TID.close} />
          </DialogDragHandle>
          <SoundBoard />
        </DialogContent>
      </Dialog>
    </DialogPeekInspection.Provider>
  );
}

export function SoundBoardPage() {
  return (
    <main className="sound-audition-page">
      <h1 className="sound-audition-header font-title text-[22px]">音效试听</h1>
      <SoundBoard />
    </main>
  );
}
