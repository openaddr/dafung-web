import { subscribeAudioPlayback } from "./audio";

export const OPENING_MUSIC_DUCK = {
  gain: 10 ** (-5 / 20),
  attackMs: 64,
  releaseMs: 300,
} as const;

export function subscribeOpeningMusicGain(setGain: (gain: number) => void): () => void {
  const openings = new Set<number>();
  let gain = 1;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const rampTo = (target: number, durationMs: number) => {
    clearTimeout(timer);
    const from = gain;
    const beganAt = performance.now();
    const update = () => {
      const elapsed = Math.min(durationMs, performance.now() - beganAt);
      gain = from + (target - from) * (elapsed / durationMs);
      setGain(gain);
      if (elapsed < durationMs) timer = setTimeout(update, Math.min(16, durationMs - elapsed));
    };
    update();
  };

  const reset = () => {
    openings.clear();
    clearTimeout(timer);
    gain = 1;
    setGain(gain);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") reset();
  };
  const unsubscribe = subscribeAudioPlayback((event) => {
    if (event.sound !== "gameStart" || document.visibilityState === "hidden") return;
    if (event.kind === "start") {
      openings.add(event.instanceId);
      if (openings.size === 1) rampTo(OPENING_MUSIC_DUCK.gain, OPENING_MUSIC_DUCK.attackMs);
    } else if (openings.delete(event.instanceId) && openings.size === 0) {
      rampTo(1, OPENING_MUSIC_DUCK.releaseMs);
    }
  });
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    reset();
  };
}
