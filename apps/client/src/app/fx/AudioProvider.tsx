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
  DEFAULT_MATCH_MUSIC,
  readMatchMusicPreference,
  writeMatchMusicPreference,
  type MatchMusicPreference,
} from "./match-music-preference";

interface MatchMusicSettings extends MatchMusicPreference {
  track: string;
  setEnabled: (enabled: boolean) => void;
  setVolume: (volume: number) => void;
}

interface AudioCtxValue {
  muted: boolean;
  toggleMuted: () => void;
  music: MatchMusicSettings | null;
}

const AudioCtx = createContext<AudioCtxValue | null>(null);

/** 音效开关与本机的背景音乐设置。控制器的音效仍走 getAudio()。 */
export function useAudio(): AudioCtxValue | null {
  return useContext(AudioCtx);
}

export function AudioProvider({
  children,
  matchMusicTrack = null,
}: {
  children: ReactNode;
  matchMusicTrack?: string | null;
}) {
  const [muted, setMuted] = useState(false);
  const [music, setMusic] = useState(() =>
    matchMusicTrack === null ? DEFAULT_MATCH_MUSIC : readMatchMusicPreference(),
  );

  useEffect(() => {
    if (matchMusicTrack !== null) writeMatchMusicPreference(music);
  }, [matchMusicTrack, music]);

  useLayoutEffect(() => {
    const audio = new MediaAudioPlayer();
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
        getAudio().setMuted(nextMuted);
        setMuted(nextMuted);
      },
      music:
        matchMusicTrack === null
          ? null
          : {
              track: matchMusicTrack,
              ...music,
              setEnabled: (enabled) => setMusic((previous) => ({ ...previous, enabled })),
              setVolume: (volume) => setMusic((previous) => ({ ...previous, volume })),
            },
    }),
    [muted, matchMusicTrack, music],
  );

  return <AudioCtx.Provider value={value}>{children}</AudioCtx.Provider>;
}
