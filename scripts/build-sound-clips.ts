// 用法：bun scripts/build-sound-clips.ts [音效事件 ...]。常规构建直接使用已提交的成品。
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import sources from "../apps/client/public/assets/manifest.json";
import {
  ORIGINAL_CLIPS,
  SOUND_CLIPS,
  SOUND_EVENTS,
  soundClipsFor,
  type SoundClip,
  type SoundEvent,
} from "../apps/client/src/app/fx/sound-clips";

type RecordingId = Extract<keyof typeof sources, `audio:${string}`>;
type Recording = { path: string; source?: string; review_required?: boolean };

const rate = 48_000;
const publicDir = resolve(import.meta.dir, "../apps/client/public");
const playbackDir = join(publicDir, "assets/audio/playback");

function recordingPath(asset: Recording | undefined, label: string): string {
  if (!asset?.source || asset.review_required !== false)
    throw new Error(`录音缺少已核对的来源 ${label}`);
  return join(publicDir, asset.path);
}

function render(duration: number, mix: (output: Float32Array) => void) {
  // 预留 10ms 尾部静音，避免编码结束帧切掉余韵。
  const samples = new Float32Array(Math.round((duration + 0.01) * rate));
  mix(samples);
  return samples;
}

interface RecordingEdit {
  offset?: number;
  highPassHz?: number;
  lowPassHz?: number;
  speed?: number;
  releaseMs?: number;
  decay?: "qua" | "exp";
}

function mixRecording(
  output: Float32Array,
  id: RecordingId,
  startAt: number,
  duration: number,
  gain: number,
  {
    offset = 0,
    highPassHz,
    lowPassHz,
    speed = 1,
    releaseMs = 35,
    decay = "exp",
  }: RecordingEdit = {},
) {
  const filters: string[] = [];
  if (speed !== 1) {
    filters.push(
      `aformat=sample_rates=${rate}`,
      `asetrate=${Math.round(rate * speed)}`,
      `aresample=${rate}`,
    );
  }
  // 裁剪和渐隐使用片段内的时间，避免录音的原始偏移影响时长。
  filters.push("asetpts=N/SR/TB");
  if (highPassHz !== undefined) filters.push(`highpass=f=${highPassHz}`);
  if (lowPassHz !== undefined) filters.push(`lowpass=f=${lowPassHz}`);
  // 磬和号声用较长的平方曲线保留渐弱过程，短拟音快速收尾。
  const release = Math.min(releaseMs / 1000, duration);
  filters.push(
    "afade=t=in:d=0.004",
    `afade=t=out:st=${duration - release}:d=${release}:curve=${decay}`,
  );
  const decoded = Bun.spawnSync(
    [
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      String(startAt),
      "-i",
      recordingPath(sources[id], id),
      "-t",
      String(duration),
      "-af",
      filters.join(","),
      "-ac",
      "1",
      "-ar",
      String(rate),
      "-f",
      "f32le",
      "pipe:1",
    ],
    { stdin: "ignore", stderr: "inherit", stdout: "pipe" },
  );
  if (decoded.exitCode !== 0 || decoded.stdout.length === 0) throw new Error(`读取录音 ${id} 失败`);
  const samples = new Float32Array(
    decoded.stdout.buffer,
    decoded.stdout.byteOffset,
    decoded.stdout.byteLength / Float32Array.BYTES_PER_ELEMENT,
  );
  const first = Math.round(offset * rate);
  if (first + samples.length > output.length) throw new Error(`录音 ${id} 超出成品时长`);
  for (let i = 0; i < samples.length; i++) output[first + i] += samples[i] * gain;
}

const campaignHornDuration = 0.64;

function playCampaignHorn(output: Float32Array, offset: number, gain: number) {
  mixRecording(output, "audio:horn-note", 0.026, campaignHornDuration, gain, {
    offset,
    releaseMs: 348,
    decay: "qua",
  });
}

function verdictChime(speeds: readonly number[], targetRms: number) {
  const samples = render(0.58, (out) => {
    for (const [note, speed] of speeds.entries()) {
      const hasSecond = speeds.length > 1 && note === 0;
      const offset = note * 0.144;
      mixRecording(out, "audio:woodblock", 0.008, 0.102, 0.065, {
        offset,
        speed: 0.8,
        lowPassHz: 1250,
      });
      mixRecording(out, "audio:singing-bowl", 0.036, hasSecond ? 0.25 : 0.426, 1, {
        offset,
        speed,
        lowPassHz: 1850,
        releaseMs: hasSecond ? 210 : 385,
        decay: "qua",
      });
    }
  });
  // 等长成品按均方根配平三种判词响度。
  const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
  const gain = targetRms / rms;
  for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  return samples;
}

const mixes: Partial<Record<SoundEvent, () => Float32Array>> = {
  gameStart: () => render(campaignHornDuration, (out) => playCampaignHorn(out, 0, 1.04)),
  victoryDrum: () =>
    render(0.39, (out) => {
      mixRecording(out, "audio:bass-drum", 0.055, 0.39, 0.32, { releaseMs: 100 });
    }),
  victory: () => {
    const hornAt = 0.124;
    return render(hornAt + campaignHornDuration, (out) => {
      mixRecording(out, "audio:stamp-seal", 0.284, 0.178, 0.65);
      playCampaignHorn(out, hornAt, 1.58);
    });
  },
  coinsBox: () =>
    render(0.185, (out) => {
      mixRecording(out, "audio:coins-box", 0.695, 0.185, 0.37, {
        speed: 0.78,
        lowPassHz: 6100,
        releaseMs: 65,
      });
    }),
  coin: () =>
    render(0.19, (out) => {
      // 一枚铜钱落木。把木响和较低的回弹错开，减轻最初一碰的尖响。
      mixRecording(out, "audio:coin", 0.552, 0.19, 0.73, {
        speed: 0.88,
        lowPassHz: 3550,
        releaseMs: 65,
      });
      mixRecording(out, "audio:woodblock", 0.008, 0.15, 0.046, {
        offset: 0.015,
        speed: 0.73,
        highPassHz: 300,
        lowPassHz: 1550,
        releaseMs: 42,
      });
      mixRecording(out, "audio:coin", 0.552, 0.16, 0.36, {
        offset: 0.03,
        speed: 0.71,
        lowPassHz: 2900,
        releaseMs: 65,
      });
      mixRecording(out, "audio:coin", 0.864, 0.147, 0.19, {
        offset: 0.043,
        speed: 0.32,
        lowPassHz: 1800,
        releaseMs: 96,
        decay: "qua",
      });
    }),
  pay: () =>
    render(0.204, (out) => {
      // 布袋摩擦包住摇钱声，金属先收，留下织物的低响。
      mixRecording(out, "audio:flag-flaps", 0.065, 0.204, 0.98, {
        speed: 0.88,
        highPassHz: 360,
        lowPassHz: 1450,
        releaseMs: 36,
        decay: "qua",
      });
      mixRecording(out, "audio:coins-shake", 0.408, 0.18, 0.6, {
        offset: 0.023,
        speed: 0.51,
        lowPassHz: 1400,
        releaseMs: 59,
      });
    }),
  buy: () =>
    render(0.23, (out) => {
      mixRecording(out, "audio:stamp-seal", 0.281, 0.125, 0.47);
      mixRecording(out, "audio:coins-shake", 0.392, 0.168, 0.18, {
        offset: 0.062,
        lowPassHz: 5400,
      });
    }),
  cashTransfer: () =>
    render(0.215, (out) => {
      // 交接先听到掌心的碎响，再听到接过的一碰。
      mixRecording(out, "audio:coins-shake", 0.4, 0.121, 0.27, { speed: 0.76, lowPassHz: 4100 });
      mixRecording(out, "audio:coin", 0.555, 0.115, 0.82, {
        offset: 0.1,
        lowPassHz: 5000,
      });
    }),
  upgrade: () =>
    render(0.222, (out) => {
      mixRecording(out, "audio:wood-latch", 0.002, 0.076, 0.18, {
        highPassHz: 120,
        lowPassHz: 2900,
      });
      mixRecording(out, "audio:wood-latch", 0.073, 0.127, 0.23, {
        offset: 0.095,
        speed: 0.86,
        highPassHz: 120,
        lowPassHz: 2600,
        releaseMs: 51,
      });
    }),
  cityHit: () =>
    render(0.169, (out) => {
      mixRecording(out, "audio:stone-impact", 0.024, 0.169, 0.15, { lowPassHz: 4400 });
    }),
  cityBreach: () =>
    render(0.63, (out) => {
      mixRecording(out, "audio:stone-crash", 0.003, 0.63, 0.19, {
        highPassHz: 95,
        lowPassHz: 4600,
      });
      mixRecording(out, "audio:bass-drum", 0.063, 0.183, 0.09, { speed: 0.91, lowPassHz: 810 });
    }),
  cityConquest: () =>
    render(0.49, (out) => {
      mixRecording(out, "audio:wood-latch", 0.002, 0.158, 0.33, {
        speed: 0.76,
        highPassHz: 125,
        lowPassHz: 2450,
      });
      mixRecording(out, "audio:bass-drum", 0.069, 0.198, 0.19, {
        offset: 0.006,
        speed: 0.83,
        lowPassHz: 860,
      });
      mixRecording(out, "audio:gate-splinter", 1.643, 0.256, 0.72, {
        highPassHz: 150,
        lowPassHz: 5600,
      });
      // 断栓后立即展旗，第一拍在三倍追帧的多城分银前收弱。原片接着的回摆轻 12 dB。
      const flag = { speed: 0.8, highPassHz: 335, lowPassHz: 6400 };
      mixRecording(out, "audio:flag-flaps", 0.043, 0.12, 3.3, {
        ...flag,
        offset: 0.13,
        releaseMs: 56,
        decay: "qua",
      });
      mixRecording(out, "audio:flag-flaps", 0.139, 0.24, 0.825, {
        ...flag,
        offset: 0.25,
        releaseMs: 60,
      });
    }),
  ledgerClose: () =>
    render(0.23, (out) => {
      mixRecording(out, "audio:scroll-unroll", 3.044, 0.15, 1.55, { lowPassHz: 2900 });
      mixRecording(out, "audio:stamp-seal", 0.281, 0.15, 0.48, { offset: 0.08, lowPassHz: 1700 });
      mixRecording(out, "audio:wood-latch", 0.072, 0.122, 0.15, { offset: 0.073, lowPassHz: 980 });
    }),
  jinnangDraw: () =>
    render(0.244, (out) => {
      // 纸边划过的清响下叠一层放慢的纸面摩擦，保持一次抽取的长度。
      mixRecording(out, "audio:scroll-unroll", 1.544, 0.244, 1.44, {
        highPassHz: 145,
        lowPassHz: 3850,
        releaseMs: 56,
      });
      mixRecording(out, "audio:scroll-unroll", 1.55, 0.244, 3.15, {
        speed: 0.84,
        highPassHz: 125,
        lowPassHz: 1080,
        releaseMs: 46,
        decay: "qua",
      });
    }),
  jinnangCountered: () =>
    render(0.155, (out) => {
      mixRecording(out, "audio:metal-clasp", 0.119, 0.074, 0.32, {
        lowPassHz: 4450,
        releaseMs: 19,
      });
      mixRecording(out, "audio:singing-bowl", 0.036, 0.143, 0.27, {
        offset: 0.012,
        speed: 0.72,
        releaseMs: 68,
      });
    }),
  jinnangRestored: () =>
    render(0.313, (out) => {
      mixRecording(out, "audio:metal-clasp", 0.119, 0.074, 0.21, {
        lowPassHz: 4450,
        releaseMs: 20,
      });
      mixRecording(out, "audio:singing-bowl", 0.036, 0.17, 0.28, {
        offset: 0.008,
        speed: 0.72,
        releaseMs: 80,
      });
      mixRecording(out, "audio:singing-bowl", 0.036, 0.22, 0.29, {
        offset: 0.093,
        speed: 0.91,
        releaseMs: 108,
      });
    }),
  reconnectFailure: () =>
    render(0.185, (out) => {
      mixRecording(out, "audio:ceramic-tap", 0.018, 0.105, 0.08, { speed: 0.75, lowPassHz: 3100 });
      mixRecording(out, "audio:ceramic-tap", 0.018, 0.115, 0.09, {
        offset: 0.07,
        speed: 0.57,
        lowPassHz: 2700,
        releaseMs: 45,
      });
    }),
  verdictChime: () => verdictChime([0.84], 0.017),
  verdictChimeWin: () => verdictChime([0.75, 0.945], 0.018),
  verdictChimeLose: () => verdictChime([0.945, 0.75], 0.018),
  reactionOpen: () =>
    render(0.165, (out) => {
      mixRecording(out, "audio:woodblock", 0.008, 0.102, 0.05, { speed: 0.84, lowPassHz: 1700 });
      mixRecording(out, "audio:ceramic-tap", 0.017, 0.165, 0.12, {
        speed: 0.91,
        lowPassHz: 3600,
        releaseMs: 115,
        decay: "qua",
      });
    }),
  reactionTick: () =>
    render(0.135, (out) => {
      // 末段在一条成品内同音高连叩，先轻后重，区别于开窗单叩和重连下行双音。
      const tap = { speed: 0.73, lowPassHz: 2900, decay: "qua" } as const;
      mixRecording(out, "audio:ceramic-tap", 0.027, 0.061, 0.11, { ...tap, releaseMs: 35 });
      mixRecording(out, "audio:ceramic-tap", 0.027, 0.074, 0.13, {
        ...tap,
        offset: 0.061,
        releaseMs: 46,
      });
    }),
};

// 只突出原录音的中频击头，保留撞木的低音和各声之间的轻重关系。
const strikeEq: Partial<Record<SoundEvent, string[]>> = {
  bankrupt: ["equalizer=f=750:t=q:w=0.75:g=6", "volume=0.847"],
  victoryDrum: ["equalizer=f=750:t=q:w=0.75:g=6", "volume=0.895"],
  ramHit: ["equalizer=f=570:t=q:w=0.8:g=6", "volume=0.935"],
};

function encode(file: string, input: string[], filters: string[], pcm?: Float32Array) {
  if (pcm?.some((sample) => !Number.isFinite(sample) || Math.abs(sample) > 1))
    throw new Error(`混制音效 ${file} 超出满幅`);
  const result = Bun.spawnSync(
    [
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...input,
      ...(filters.length ? ["-af", filters.join(",")] : []),
      "-map_metadata",
      "-1",
      "-c:a",
      "libvorbis",
      "-q:a",
      "4",
      join(playbackDir, file),
    ],
    { stdin: pcm ? new Uint8Array(pcm.buffer) : "ignore", stderr: "inherit" },
  );
  if (result.exitCode !== 0) throw new Error(`生成 ${file} 失败`);
}

const encoded = new Set<string>();
function buildClip(event: SoundEvent, clip: SoundClip, eq: string[]) {
  if (encoded.has(clip.file)) return;
  encoded.add(clip.file);
  if (clip.kind === "mix") {
    const generate = mixes[event];
    if (!generate) throw new Error(`缺少 ${event} 的录音混制配方`);
    encode(
      clip.file,
      ["-f", "f32le", "-ar", String(rate), "-ac", "1", "-i", "pipe:0"],
      eq,
      generate(),
    );
    return;
  }

  const { sourceFile = clip.file } = clip;
  const asset = Object.values(sources).find(({ path }) => path === `assets/audio/${sourceFile}`);
  const sourcePath = recordingPath(asset, sourceFile);
  if (!clip.trim) return;
  const { startAt = 0, stopAt, attackMs, releaseMs, gain = 1 } = clip.trim;
  const duration = stopAt - startAt;
  const release = releaseMs / 1000;
  encode(
    clip.file,
    ["-ss", String(startAt), "-i", sourcePath, "-ac", "1", "-t", String(duration)],
    [
      `volume=${gain}`,
      ...(attackMs === undefined ? [] : [`afade=t=in:d=${attackMs / 1000}`]),
      `afade=t=out:st=${duration - release}:d=${release}:curve=exp`,
      ...eq,
    ],
  );
}

const requested = Bun.argv.slice(2);
for (const event of requested) {
  if (!Object.hasOwn(SOUND_CLIPS, event)) throw new Error(`未知音效事件 ${event}`);
}
const events = requested.length ? (requested as SoundEvent[]) : SOUND_EVENTS;
mkdirSync(playbackDir, { recursive: true });
const originals: Partial<Record<SoundEvent, SoundClip>> = ORIGINAL_CLIPS;
for (const event of events) {
  const eq = strikeEq[event] ?? [];
  for (const clip of soundClipsFor(event)) buildClip(event, clip, eq);
  const original = originals[event];
  if (original) buildClip(event, original, []);
}
