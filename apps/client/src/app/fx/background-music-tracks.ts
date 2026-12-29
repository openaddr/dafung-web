import { DEFAULT_BACKGROUND_MUSIC } from "./background-music-preference";

export type BackgroundMusicScene = "home" | "room" | "match";
export type BackgroundMusicTracks = Readonly<Record<BackgroundMusicScene, string | null>>;

export const BACKGROUND_MUSIC_TRACKS: BackgroundMusicTracks = {
  home: "/assets/audio/music/home/home-bgm.mp3",
  room: "/assets/audio/music/room/room-bgm.mp3",
  match: "/assets/audio/music/match/match-bgm.mp3",
};

// 按整曲响度对齐首页，给攻陷等重音留出叠加余量。
const TRACK_GAIN_DB: Record<BackgroundMusicScene, number> = {
  home: 0,
  room: -2,
  match: -6,
};

export function backgroundMusicVolume(scene: BackgroundMusicScene, percent: number): number {
  // 首页单声道真峰值约 +2.6 dBTP。滑杆超过默认值后，三曲同步增加衰减，满档多降 4 dB。
  const start = DEFAULT_BACKGROUND_MUSIC.volume;
  const headroomDb = (4 * Math.max(0, percent - start)) / (100 - start);
  return (percent / 100) * 10 ** ((TRACK_GAIN_DB[scene] - headroomDb) / 20);
}
