import { expect, test } from "bun:test";
import { prepareArkWebMedia, playableUrl } from "@app/fx/arkweb-media";
import { BACKGROUND_MUSIC_TRACKS } from "@app/fx/background-music-tracks";
import { SOUND_CLIPS, soundClipUrl } from "@app/fx/sound-clips";

test("鸿蒙用包内数据生成可播放的地址，配乐、对局音效、试听共用，缺失报错", async () => {
  const paths = [
    BACKGROUND_MUSIC_TRACKS.match!,
    soundClipUrl(SOUND_CLIPS.diceLand),
    "/assets/audio/coin-drop.ogg",
    "/assets/audio/playback/wood_falling_02.ogg",
  ];
  const wav = "/assets/audio/playback/wood_falling_02.wav";
  expect(playableUrl(paths[0])).toBe(paths[0]);
  {
    using _media = await prepareArkWebMedia(async (url) => {
      if (url === "/arkweb-media.json") {
        return Response.json(
          Object.fromEntries(paths.map((path) => [path, path === paths[3] ? wav : path])),
        );
      }
      return new Response(url, {
        headers: { "Content-Type": url.endsWith(".mp3") ? "audio/mpeg" : "audio/ogg" },
      });
    });
    for (const path of paths) {
      const src = playableUrl(path);
      expect(src).toStartWith("blob:");
      expect(await (await fetch(src)).text()).toBe(path === paths[3] ? wav : path);
      expect(playableUrl(path)).toBe(src);
    }
    expect(() => playableUrl("/assets/audio/absent.ogg")).toThrow("absent.ogg");
  }
  expect(playableUrl(paths[0])).toBe(paths[0]);
});
