import type { SoundEvent } from "@app/fx/sound-clips";

export const SOUND_TID = {
  dialog: "sound-audition-dialog",
  close: "sound-audition-close",
  play: (event: SoundEvent) => `sound-audition-${event}`,
  error: "sound-audition-error",
  candidates: (event: SoundEvent) => `sound-candidates-${event}`,
  candidatesClose: "sound-candidates-close",
  candidateFile: "sound-candidate-file",
  candidatePlay: (key: string) => `sound-candidate-play-${key}`,
  removeCandidate: (key: string) => `sound-candidate-remove-${key}`,
} as const;
