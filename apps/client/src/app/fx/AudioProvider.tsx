// 组件收口:器物豁免(永久)——器物件,交互收口规则不适用(细则 docs/design/组件收口.md)
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { MediaAudioPlayer, setAudio, getAudio } from "./audio";
import {
  DEFAULT_BACKGROUND_MUSIC,
  readBackgroundMusicPreference,
  writeBackgroundMusicPreference,
  type BackgroundMusicPreference,
} from "./background-music-preference";
import type { BackgroundMusicTracks } from "./background-music-tracks";
import { SoundTuningStore } from "./sound-tuning";

interface BackgroundMusicSettings extends BackgroundMusicPreference {
  tracks: BackgroundMusicTracks;
  setEnabled: (enabled: boolean) => void;
  setVolume: (volume: number) => void;
}

interface AudioCtxValue {
  muted: boolean;
  toggleMuted: () => void;
  music: BackgroundMusicSettings | null;
  tuning: SoundTuningStore;
}

const AudioCtx = createContext<AudioCtxValue | null>(null);

/** 音效开关与本机的背景音乐设置。控制器的音效仍走 getAudio()。 */
export function useAudio(): AudioCtxValue | null {
  return useContext(AudioCtx);
}

export function AudioProvider({
  children,
  musicTracks,
}: {
  children: ReactNode;
  musicTracks?: BackgroundMusicTracks;
}) {
  const [muted, setMuted] = useState(false);
  const [tuning] = useState(() => new SoundTuningStore());
  const [music, setMusic] = useState(() =>
    musicTracks === undefined ? DEFAULT_BACKGROUND_MUSIC : readBackgroundMusicPreference(),
  );

  useEffect(() => {
    if (musicTracks !== undefined) writeBackgroundMusicPreference(music);
  }, [musicTracks, music]);

  useLayoutEffect(() => {
    const audio = new MediaAudioPlayer({ getTuning: tuning.get });
    void tuning.restore().catch((error) => {
      console.warn("[audio] 本机音效设置读取失败", error);
    });
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") audio.stop("all");
    };
    setAudio(audio);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setAudio(null);
    };
  }, [tuning]);

  const value = useMemo<AudioCtxValue>(
    () => ({
      muted,
      tuning,
      toggleMuted: () => {
        const nextMuted = !muted;
        getAudio().setMuted(nextMuted);
        setMuted(nextMuted);
      },
      music:
        musicTracks === undefined
          ? null
          : {
              tracks: musicTracks,
              ...music,
              setEnabled: (enabled) => setMusic((previous) => ({ ...previous, enabled })),
              setVolume: (volume) => setMusic((previous) => ({ ...previous, volume })),
            },
    }),
    [muted, musicTracks, music, tuning],
  );

  return <AudioCtx.Provider value={value}>{children}</AudioCtx.Provider>;
}
