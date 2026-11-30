export interface BackgroundMusicPreference {
  enabled: boolean;
  volume: number;
}

// 首页与对局共用已保存的背景音乐偏好。
const MUSIC_PREFERENCE_KEY = "dafung.matchMusic";
export const DEFAULT_BACKGROUND_MUSIC: Readonly<BackgroundMusicPreference> = {
  enabled: true,
  volume: 10,
};

export function readBackgroundMusicPreference(): BackgroundMusicPreference {
  const saved = localStorage.getItem(MUSIC_PREFERENCE_KEY);
  if (saved === null) return { ...DEFAULT_BACKGROUND_MUSIC };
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

export function writeBackgroundMusicPreference(value: BackgroundMusicPreference): void {
  localStorage.setItem(MUSIC_PREFERENCE_KEY, JSON.stringify(value));
}
