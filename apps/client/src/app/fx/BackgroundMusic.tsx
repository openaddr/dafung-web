import { memo, useLayoutEffect, useRef } from "react";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { backgroundMusicVolume, type BackgroundMusicScene } from "./background-music-tracks";
import { useAudio } from "./AudioProvider";
import { playableUrl } from "./arkweb-media";
import { subscribeOpeningMusicGain } from "./opening-music-duck";

export const BackgroundMusic = memo(function BackgroundMusic({
  scene,
  active,
}: {
  scene: BackgroundMusicScene;
  active: boolean;
}) {
  const music = useAudio()?.music;
  const track = music?.tracks[scene];
  const volume = music?.volume;
  const playing = active && track != null && music?.enabled === true && music.volume > 0;
  const ref = useRef<HTMLAudioElement>(null);
  const mix = useRef({ volume: 1, gain: 1 });

  useLayoutEffect(() => {
    if (ref.current === null || volume === undefined) return;
    mix.current.volume = backgroundMusicVolume(scene, volume);
    ref.current.volume = mix.current.volume * mix.current.gain;
  }, [scene, track, volume]);

  // 滑到零或关掉配乐只暂停媒体，起兵短号仍按实际开播和结束调节增益。
  useLayoutEffect(() => {
    const media = ref.current;
    if (scene !== "match" || media === null) return;
    return subscribeOpeningMusicGain((gain) => {
      mix.current.gain = gain;
      media.volume = mix.current.volume * gain;
    });
  }, [scene, track]);

  useLayoutEffect(() => {
    const media = ref.current;
    if (!playing || media === null) return;
    let disposed = false;
    let failed = false;
    const fail = (error: unknown) => {
      if (disposed || failed) return;
      failed = true;
      console.warn("背景音乐播放失败", error);
      const pushHint =
        scene === "room" ? useNetStore.getState().pushHint : useGameStore.getState().pushHint;
      pushHint("背景音乐播放失败", "error");
    };
    const onError = () => fail(media.error);
    const start = () => {
      if (failed || document.visibilityState === "hidden" || !media.paused) return;
      void media.play().catch((error: unknown) => {
        // 暂停会取消待开播的请求。WebView 要求用户操作时，等下一次触屏。
        if (
          error instanceof DOMException &&
          (error.name === "AbortError" || error.name === "NotAllowedError")
        ) {
          return;
        }
        fail(error);
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") media.pause();
      else start();
    };
    media.addEventListener("error", onError);
    document.addEventListener("visibilitychange", onVisibilityChange);
    document.addEventListener("pointerup", start, true);
    start();
    return () => {
      disposed = true;
      media.removeEventListener("error", onError);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("pointerup", start, true);
      media.pause();
    };
  }, [playing, scene, track]);

  return track == null ? null : <audio ref={ref} src={playableUrl(track)} loop preload="none" />;
});
