export type BackgroundMusicScene = "home" | "room" | "match";
export type BackgroundMusicTracks = Readonly<Record<BackgroundMusicScene, string | null>>;

export const BACKGROUND_MUSIC_TRACKS: BackgroundMusicTracks = {
  home: "/assets/audio/music/home/home-bgm.mp3",
  room: null,
  match: "/assets/audio/music/match/match-bgm.mp3",
};
