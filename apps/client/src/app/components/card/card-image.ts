type CardImage = HTMLImageElement | Promise<HTMLImageElement>;

// 图稿只取自公开目录。每份文档按 URL 留一张原图，不保留牌面画布或任何持有信息。
const sessions = new WeakMap<Document, Map<string, CardImage>>();

export function cardImage(src: string): CardImage {
  let images = sessions.get(document);
  if (images === undefined) {
    images = new Map();
    sessions.set(document, images);
  }
  const cached = images.get(src);
  if (cached !== undefined) return cached;

  const image = new Image();
  image.src = src;
  const loading = image.decode().then(
    () => {
      images.set(src, image);
      return image;
    },
    (cause: unknown) => {
      images.delete(src);
      throw new Error(`画心解码失败（${src}）`, { cause });
    },
  );
  images.set(src, loading);
  return loading;
}
