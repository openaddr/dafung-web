let sources: Map<string, string> | null = null;

export function playableUrl(path: string): string {
  if (sources === null) return path;
  const url = sources.get(path);
  if (url === undefined) throw new Error(`未加载的音频 ${path}`);
  return url;
}

// ArkWeb 直接播放 tauri:// 本地媒体会报 MEDIA_ERR_SRC_NOT_SUPPORTED。
// 在播放器预热前一次读完随包音频。对象 URL 与当前文档同寿命，切换场景时复用。
export async function prepareArkWebMedia(request: (url: string) => Promise<Response> = fetch) {
  const manifest = await request("/arkweb-media.json");
  if (!manifest.ok) throw new Error(`读取音频清单失败 HTTP ${manifest.status}`);
  const files: Record<string, string> = await manifest.json();
  const clips = await Promise.all(
    Object.entries(files).map(async ([path, file]) => {
      const response = await request(file);
      if (!response.ok) throw new Error(`读取音频失败 ${path} HTTP ${response.status}`);
      const data = await response.blob();
      if (!data.size || !(data.type.startsWith("audio/") || data.type === "application/ogg")) {
        throw new Error(`音频格式错误 ${path} ${data.type}`);
      }
      return { path, data };
    }),
  );
  const urls = new Map(clips.map(({ path, data }) => [path, URL.createObjectURL(data)]));
  sources = urls;
  return {
    [Symbol.dispose]() {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      sources = null;
    },
  };
}
