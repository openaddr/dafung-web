import type { SoundEvent } from "@app/fx/sound-clips";

export const SOUND_TID = {
  dialog: "sound-audition-dialog",
  close: "sound-audition-close",
  play: (event: SoundEvent) => `sound-audition-${event}`,
  error: "sound-audition-error",
  tune: (event: SoundEvent) => "sound-tune-" + event,
  tuningDialog: "sound-tuning-dialog",
  tuningFile: "sound-tuning-file",
  tuningVolume: "sound-tuning-volume",
  tuningOriginal: "sound-tuning-original",
  tuningPreview: "sound-tuning-preview",
  tuningApply: "sound-tuning-apply",
  tuningReset: "sound-tuning-reset",
} as const;
