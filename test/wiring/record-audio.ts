import { setAudio, type SoundEvent } from "@app/fx/audio";
import { SOUND_EVENTS, soundClipsFor, soundClipUrl } from "@app/fx/sound-clips";

const soundsByUrl = new Map(
  SOUND_EVENTS.flatMap((event) =>
    soundClipsFor(event).map((clip) => [soundClipUrl(clip), event] as const),
  ),
);

/** 真实播放器的每条轮换录音都对应同一个演出事件。 */
export function soundEventOf(src: string | null): SoundEvent {
  const event = src === null ? undefined : soundsByUrl.get(src);
  if (event === undefined) throw new Error(`未知音效素材 ${src}`);
  return event;
}

export function recordAudio(): SoundEvent[] {
  const sounds: SoundEvent[] = [];
  const play = (sound: SoundEvent) => {
    sounds.push(sound);
    return true;
  };
  const player = {
    play,
    defer: (sound: SoundEvent) => () => play(sound),
    stop() {},
    setMuted() {},
    dispose() {},
  };
  setAudio(player);
  return sounds;
}
