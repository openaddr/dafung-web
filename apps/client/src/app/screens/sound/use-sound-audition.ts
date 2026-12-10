import { useLayoutEffect, useRef, useState } from "react";
import { MediaAudioPlayer, type SoundEvent } from "@app/fx/audio";
import type { SoundTuning } from "@app/fx/sound-tuning";

export function useSoundAudition(getTuning?: (event: SoundEvent) => SoundTuning | null) {
  const player = useRef<MediaAudioPlayer | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stop = () => {
    player.current?.stop("all");
    setPlaying(null);
  };

  useLayoutEffect(() => {
    const stopOnHide = () => {
      if (document.visibilityState !== "hidden") return;
      player.current?.stop("all");
      setPlaying(null);
    };
    document.addEventListener("visibilitychange", stopOnHide);
    return () => {
      document.removeEventListener("visibilitychange", stopOnHide);
      player.current?.dispose();
      player.current = null;
    };
  }, []);

  const play = (
    event: SoundEvent,
    label: string,
    key: string = event,
    tuning?: SoundTuning | null,
  ) => {
    setError(null);
    if (playing === key) {
      stop();
      return;
    }
    if (document.visibilityState === "hidden") return;
    const audio = (player.current ??= new MediaAudioPlayer({ preload: false, getTuning }));
    setPlaying(key);
    audio.audition(
      event,
      (played) => {
        setPlaying(null);
        if (!played) setError("「" + label + "」播放失败，请重试。");
      },
      tuning,
    );
  };

  return { playing, error, play, stop, clearError: () => setError(null) };
}
