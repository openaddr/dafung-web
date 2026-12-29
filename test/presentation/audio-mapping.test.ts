import { describe, expect, it } from "bun:test";
import { SOUND_EVENTS, soundClipsFor, soundClipUrl } from "@app/fx/sound-clips";
import { resolve } from "node:path";

describe("对局音效素材表", () => {
  it("每个对局音效的各条成品都已入库，轮换时不会选到重复的文件", async () => {
    for (const event of SOUND_EVENTS) {
      const urls = soundClipsFor(event).map(soundClipUrl);
      expect(new Set(urls).size, event).toBe(urls.length);
      for (const url of urls) {
        const path = resolve(import.meta.dir, "../../apps/client/public", `.${url}`);
        expect(await Bun.file(path).exists(), `${event} 缺少 ${path}`).toBe(true);
      }
    }
  });

  it("同一录音的共享裁剪一致，收尾渐隐短于裁剪长度", () => {
    const trimByFile = new Map();
    for (const clip of SOUND_EVENTS.flatMap(soundClipsFor)) {
      if (clip.kind !== "recording" || !clip.trim) continue;
      expect(clip.trim.releaseMs).toBeLessThan(clip.trim.stopAt * 1000);
      if (trimByFile.has(clip.file)) expect(clip.trim).toEqual(trimByFile.get(clip.file));
      else trimByFile.set(clip.file, clip.trim);
    }
  });
});
