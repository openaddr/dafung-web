export interface MatchMusicPreference {
  enabled: boolean;
  volume: number;
}

const MUSIC_PREFERENCE_KEY = "dafung.matchMusic";
export const DEFAULT_MATCH_MUSIC: Readonly<MatchMusicPreference> = { enabled: true, volume: 10 };

export function readMatchMusicPreference(): MatchMusicPreference {
  const saved = localStorage.getItem(MUSIC_PREFERENCE_KEY);
  if (saved === null) return { ...DEFAULT_MATCH_MUSIC };
  const value: unknown = JSON.parse(saved);
  if (
    typeof value !== "object" ||
    value === null ||
    !("enabled" in value) ||
    typeof value.enabled !== "boolean" ||
    !("volume" in value) ||
    typeof value.volume !== "number" ||
    !Number.isInteger(value.volume) ||
    value.volume < 0 ||
    value.volume > 100
  ) {
    throw new Error("背景音乐设置无效");
  }
  return { enabled: value.enabled, volume: value.volume };
}

export function writeMatchMusicPreference(value: MatchMusicPreference): void {
  localStorage.setItem(MUSIC_PREFERENCE_KEY, JSON.stringify(value));
}
