// 对局音效的素材、响度与收尾。裁剪和混制在打包前生成，播放侧直接读成品。
interface Recording {
  kind: "recording";
  file: string;
  /** 同一录音制作多版时，指定与成品异名的原片。 */
  sourceFile?: string;
  volume: number;
  trim?: { startAt?: number; stopAt: number; attackMs?: number; releaseMs: number; gain?: number };
}

export type SoundClip = Recording | { kind: "mix"; file: string };
type SoundEntry = SoundClip & { alternatives?: readonly Recording[] };

function woodTap(file: string, gain: number): Recording {
  // 原始 Vorbis 解码峰值超过满幅，在转码前配平，保留第一毫秒的起音。
  return { kind: "recording", file, volume: 1, trim: { stopAt: 0.122, releaseMs: 32, gain } };
}

function recordingRecipe(durationSec: number, releaseMs: number) {
  return (file: string, startAt: number, gain: number): Recording => ({
    kind: "recording",
    file,
    volume: 1,
    trim: { startAt, stopAt: startAt + durationSec, releaseMs, gain },
  });
}

// 两次滑牌和扇牌末尾的一次纸擦，把重音对齐在开播后约 50 毫秒。
const cardEdge = recordingRecipe(0.124, 24);
// 只留首次落下和轻弹，下一拍的摸牌与守城收入另起一声。
const coinDrop = recordingRecipe(0.148, 28);
// 掌心短促的连续轻碰，避开原录音中最尖的一下。
const coinHandoff = recordingRecipe(0.2, 35);
// 只留一记短碰，滚落的余音留给破防。
const stoneHit = recordingRecipe(0.122, 36);
// 撞门保留一记木响与短促共鸣，三倍追帧时也在归账前收尾。
const ramBlow = recordingRecipe(0.148, 38);

function woodLatch(file: string, gain: number): Recording {
  // 保留原声中相隔约 100 毫秒的两记扣合，一次升级只播一条。
  return {
    kind: "recording",
    file,
    volume: 1,
    trim: { startAt: 0.004, stopAt: 0.224, releaseMs: 38, gain },
  };
}

const clips = {
  diceLand: {
    ...woodTap("impactWood_light_000.ogg", 0.1726),
    alternatives: [
      woodTap("impactWood_light_001.ogg", 0.2109),
      woodTap("impactWood_light_002.ogg", 0.17),
    ],
  },
  ambushClash: {
    kind: "recording",
    file: "metal-hammer-hit-01.ogg",
    volume: 1,
    trim: { startAt: 0.01, stopAt: 0.192, releaseMs: 60, gain: 0.07176 },
  },
  coin: {
    ...coinDrop("item_coins_01.ogg", 0.008, 0.135),
    alternatives: [
      coinDrop("item_coins_03.ogg", 0.01, 0.1133),
      coinDrop("item_coins_04.ogg", 0.051, 0.1064),
    ],
  },
  pay: { kind: "mix", file: "pay.ogg" },
  stamp: {
    kind: "recording",
    file: "stamp-seal.ogg",
    volume: 0.3,
    trim: { startAt: 0.284, stopAt: 0.57, releaseMs: 100 },
  },
  buy: { kind: "mix", file: "property-purchase.ogg" },
  cashTransfer: {
    ...coinHandoff("handleCoins.ogg", 0.215, 0.3605),
    alternatives: [coinHandoff("handleCoins2.ogg", 0.067, 0.3777)],
  },
  upgrade: {
    ...woodLatch("wood_misc_01.ogg", 0.1422),
    alternatives: [
      woodLatch("wood_falling_02.ogg", 0.196),
      woodLatch("wood_falling_04.ogg", 0.1626),
    ],
  },
  stoneFlight: {
    kind: "recording",
    file: "swish-9.ogg",
    volume: 1,
    trim: { startAt: 0.025, stopAt: 0.185, attackMs: 3, releaseMs: 40, gain: 0.086 },
  },
  cityHit: {
    ...stoneHit("stones_01.ogg", 0.035, 0.2188),
    alternatives: [
      stoneHit("stones_02.ogg", 0.285, 0.1746),
      stoneHit("stones_03.ogg", 0.085, 0.1496),
    ],
  },
  ramRoll: {
    kind: "recording",
    file: "wood_squeak_01.ogg",
    volume: 1,
    trim: { startAt: 0.086, stopAt: 0.3, attackMs: 4, releaseMs: 45, gain: 0.12 },
  },
  ramHit: {
    ...ramBlow("impactWood_medium_000.ogg", 0, 0.16),
    alternatives: [
      ramBlow("impactWood_medium_002.ogg", 0, 0.1604),
      ramBlow("impactWood_medium_003.ogg", 0, 0.1626),
    ],
  },
  fortify: {
    kind: "recording",
    file: "chainmail1.ogg",
    volume: 1,
    trim: { startAt: 0.017, stopAt: 0.187, releaseMs: 45, gain: 0.09 },
  },
  mend: {
    kind: "recording",
    file: "wood_hammer_01.ogg",
    volume: 1,
    trim: { stopAt: 0.159, releaseMs: 42, gain: 0.06582 },
  },
  reinforce: {
    kind: "recording",
    file: "221090_1282865-lq.ogg",
    volume: 1,
    trim: { startAt: 7.316, stopAt: 7.498, releaseMs: 65, gain: 0.24309 },
  },
  shieldHit: {
    kind: "recording",
    file: "impactPlate_heavy_000.ogg",
    volume: 1,
    trim: { stopAt: 0.157, releaseMs: 50, gain: 0.09314 },
  },
  fireSweep: {
    kind: "recording",
    file: "spell_fire_05.ogg",
    volume: 1,
    trim: { startAt: 0.31, stopAt: 0.58, attackMs: 5, releaseMs: 60, gain: 0.83 },
  },
  fireBlast: {
    kind: "recording",
    file: "spell_fire_06.ogg",
    volume: 1,
    trim: { stopAt: 0.205, attackMs: 3, releaseMs: 58, gain: 0.4 },
  },
  purify: {
    kind: "recording",
    file: "splash_13.ogg",
    volume: 1,
    trim: { startAt: 0.023, stopAt: 0.27, releaseMs: 65, gain: 0.14376 },
  },
  cityBreach: { kind: "mix", file: "city-breach.ogg" },
  cityConquest: { kind: "mix", file: "city-conquest.ogg" },
  ledgerClose: { kind: "mix", file: "ledger-close.ogg" },
  bankrupt: {
    kind: "recording",
    file: "gong-long.ogg",
    volume: 0.3,
    trim: { stopAt: 2.35, releaseMs: 620 },
  },
  gameStart: { kind: "mix", file: "game-start.ogg" },
  victoryDrum: { kind: "mix", file: "victory-drum.ogg" },
  victory: { kind: "mix", file: "victory-theme.ogg" },
  stealTreasure: {
    kind: "recording",
    file: "item_gem_01.ogg",
    volume: 1,
    trim: { startAt: 0, stopAt: 0.157, releaseMs: 53, gain: 0.10304 },
  },
  marchBonus: {
    kind: "recording",
    file: "swish-11.ogg",
    volume: 1,
    trim: { startAt: 0, stopAt: 0.1, releaseMs: 22, gain: 0.06107 },
  },
  cityDamageBonus: {
    kind: "recording",
    file: "354094_6544544-lq.ogg",
    volume: 1,
    trim: { startAt: 12.255, stopAt: 12.415, releaseMs: 35, gain: 0.15413 },
  },
  skipDraw: {
    kind: "recording",
    file: "93346_428447-lq.ogg",
    volume: 1,
    trim: { startAt: 0.11, stopAt: 0.338, releaseMs: 55, gain: 0.19887 },
  },
  jinnangDraw: {
    ...cardEdge("card-slide-5.ogg", 0.076, 0.152),
    alternatives: [
      cardEdge("card-slide-7.ogg", 0.28, 0.167),
      cardEdge("card-fan-1.ogg", 0.538, 0.152),
    ],
  },
  jinnangCountered: { kind: "mix", file: "jinnang-countered.ogg" },
  jinnangRestored: { kind: "mix", file: "jinnang-restored.ogg" },
  reconnectFailure: { kind: "mix", file: "reconnect-failure.ogg" },
  coinsBox: { kind: "mix", file: "audio-coins-box.ogg" },
  verdictChime: { kind: "mix", file: "verdict-chime.ogg" },
  verdictChimeWin: { kind: "mix", file: "verdict-chime-win.ogg" },
  verdictChimeLose: { kind: "mix", file: "verdict-chime-lose.ogg" },
  reactionOpen: { kind: "mix", file: "reaction-open.ogg" },
  reactionTick: { kind: "mix", file: "reaction-tick.ogg" },
} satisfies Record<string, SoundEntry>;

export type SoundEvent = keyof typeof clips;
export const SOUND_CLIPS: Readonly<Record<SoundEvent, SoundEntry>> = clips;
export const SOUND_EVENTS = Object.keys(SOUND_CLIPS) as SoundEvent[];

/** 仅供试听和重建的旧版。锣鼓沿用同一段录音，保留均衡前的版本。 */
export const ORIGINAL_CLIPS = {
  diceLand: {
    kind: "recording",
    file: "woodblock-hit.ogg",
    volume: 0.21,
    trim: { startAt: 0.008, stopAt: 0.13, releaseMs: 32 },
  },
  jinnangDraw: { kind: "mix", file: "jinnang-draw.ogg" },
  coin: { kind: "mix", file: "coin-drop.ogg" },
  cashTransfer: { kind: "mix", file: "cash-transfer.ogg" },
  upgrade: { kind: "mix", file: "property-upgrade.ogg" },
  cityHit: { kind: "mix", file: "city-hit.ogg" },
  bankrupt: { ...clips.bankrupt, sourceFile: clips.bankrupt.file, file: "gong-long-original.ogg" },
  victoryDrum: { ...clips.victoryDrum, file: "victory-drum-original.ogg" },
} satisfies Partial<Record<SoundEvent, SoundClip>>;

/** 转码、打包、预热、实播和逐条试听共用完整清单。 */
export function soundClipsFor(event: SoundEvent): readonly SoundClip[] {
  const first = SOUND_CLIPS[event];
  return first.alternatives ? [first, ...first.alternatives] : [first];
}

export function soundClipGain(clip: SoundClip): number {
  return clip.kind === "recording" ? clip.volume : 1;
}

export function soundAssetUrl(file: string): string {
  return `/assets/audio/${file}`;
}

export function soundClipFile(clip: SoundClip): string {
  const directory = clip.kind !== "recording" || clip.trim ? "playback/" : "";
  return directory + clip.file;
}

export function soundClipUrl(clip: SoundClip): string {
  return soundAssetUrl(soundClipFile(clip));
}
