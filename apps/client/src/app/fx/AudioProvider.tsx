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

interface BackgroundMusicSettings extends BackgroundMusicPreference {
  tracks: BackgroundMusicTracks;
  setEnabled: (enabled: boolean) => void;
  setVolume: (volume: number) => void;
}

interface AudioCtxValue {
  muted: boolean;
  toggleMuted: () => void;
  music: BackgroundMusicSettings | null;
}

const AudioCtx = createContext<AudioCtxValue | null>(null);
const SFX_MUTED_KEY = "dafung.matchSfxMuted";

function readSfxMuted(): boolean {
  const saved = localStorage.getItem(SFX_MUTED_KEY);
  if (saved === null) return false;
  if (saved !== "true" && saved !== "false") throw new Error("音效开关设置无效");
  return saved === "true";
}

/** 本机的音效开关与背景音乐设置。控制器的音效仍走 getAudio()。 */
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
  const [muted, setMuted] = useState(readSfxMuted);
  const [music, setMusic] = useState(() =>
    musicTracks === undefined ? DEFAULT_BACKGROUND_MUSIC : readBackgroundMusicPreference(),
  );

  useEffect(() => {
    if (musicTracks !== undefined) writeBackgroundMusicPreference(music);
  }, [musicTracks, music]);

  useLayoutEffect(() => {
    const audio = new MediaAudioPlayer();
    audio.setMuted(muted);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") audio.stop("all");
    };
    setAudio(audio);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setAudio(null);
    };
  }, []);

  const value = useMemo<AudioCtxValue>(
    () => ({
      muted,
      toggleMuted: () => {
        const nextMuted = !muted;
        localStorage.setItem(SFX_MUTED_KEY, String(nextMuted));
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
    [muted, musicTracks, music],
  );

  return <AudioCtx.Provider value={value}>{children}</AudioCtx.Provider>;
}
