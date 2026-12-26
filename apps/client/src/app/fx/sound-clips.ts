// 对局音效的素材、响度与收尾。裁剪和混制在打包前生成，播放侧直接读成品。
type SoundClip =
  | {
      kind: "recording";
      file: string;
      volume?: number;
      trim?: { startAt?: number; stopAt: number; releaseMs: number };
    }
  | { kind: "mix"; file: string };

const clips = {
  diceLand: {
    kind: "recording",
    file: "woodblock-hit.ogg",
    volume: 0.21,
    trim: { startAt: 0.008, stopAt: 0.13, releaseMs: 32 },
  },
  coin: { kind: "mix", file: "coin-drop.ogg" },
  pay: { kind: "mix", file: "pay.ogg" },
  stamp: {
    kind: "recording",
    file: "stamp-seal.ogg",
    trim: { startAt: 0.284, stopAt: 0.57, releaseMs: 100 },
  },
  buy: { kind: "mix", file: "property-purchase.ogg" },
  cashTransfer: { kind: "mix", file: "cash-transfer.ogg" },
  upgrade: { kind: "mix", file: "property-upgrade.ogg" },
  cityHit: { kind: "mix", file: "city-hit.ogg" },
  cityBreach: { kind: "mix", file: "city-breach.ogg" },
  cityConquest: { kind: "mix", file: "city-conquest.ogg" },
  ledgerClose: { kind: "mix", file: "ledger-close.ogg" },
  bankrupt: {
    kind: "recording",
    file: "gong-long.ogg",
    trim: { stopAt: 2.35, releaseMs: 620 },
  },
  gameStart: { kind: "mix", file: "game-start.ogg" },
  victoryDrum: { kind: "mix", file: "victory-drum.ogg" },
  victory: { kind: "mix", file: "victory-theme.ogg" },
  jinnangDraw: { kind: "mix", file: "jinnang-draw.ogg" },
  jinnangCountered: { kind: "mix", file: "jinnang-countered.ogg" },
  jinnangRestored: { kind: "mix", file: "jinnang-restored.ogg" },
  reconnectFailure: { kind: "mix", file: "reconnect-failure.ogg" },
  coinsBox: { kind: "mix", file: "audio-coins-box.ogg" },
  verdictChime: { kind: "mix", file: "verdict-chime.ogg" },
  verdictChimeWin: { kind: "mix", file: "verdict-chime-win.ogg" },
  verdictChimeLose: { kind: "mix", file: "verdict-chime-lose.ogg" },
  reactionOpen: { kind: "mix", file: "reaction-open.ogg" },
  reactionTick: { kind: "mix", file: "reaction-tick.ogg" },
} satisfies Record<string, SoundClip>;

export type SoundEvent = keyof typeof clips;
export const SOUND_CLIPS: Readonly<Record<SoundEvent, SoundClip>> = clips;

export function soundClipGain(clip: SoundClip): number {
  return clip.kind === "recording" ? (clip.volume ?? 0.3) : 1;
}

export function soundAssetUrl(file: string): string {
  return `/assets/audio/${file}`;
}

export function soundClipUrl(clip: SoundClip): string {
  const directory = clip.kind !== "recording" || clip.trim ? "playback/" : "";
  return soundAssetUrl(directory + clip.file);
}
