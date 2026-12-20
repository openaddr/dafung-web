import { useCallback, useState } from "react";
import { useGameStore } from "@app/store/gameStore";
import { recordFrameWork } from "@app/frameDiag";
import { cardImage } from "./card-image";

type CardArtProps = {
  src: string;
  alt: string;
  label: string;
  className?: string;
} & ({ column?: never; row?: never } | { column: 0 | 1 | 2 | 3; row: 0 | 1 });

function paint(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  column: CardArtProps["column"],
  row: CardArtProps["row"],
) {
  // V27 图集为 4×2，仅取当前一格。画布保持原画幅，画框的 object-fit 负责裁切。
  const width = column === undefined ? image.naturalWidth : image.naturalWidth / 4;
  const height = row === undefined ? image.naturalHeight : image.naturalHeight / 2;
  const x = column === undefined ? 0 : column * width;
  const y = row === undefined ? 0 : row * height;
  // 最宽的是手册详情的 180px 画框。按屏幕密度限制单张画布，不逐张测量布局。
  const scale = Math.min(1, (180 * window.devicePixelRatio) / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("牌面绘制需要 Canvas 2D");
  ctx.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
}

/** 挂载就画已解码的原图。只有这张图尚未就绪时才订阅它的解码结果。 */
export function CardArt({ src, alt, label, className, column, row }: CardArtProps) {
  const [failed, setFailed] = useState<string>();
  const attach = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (canvas === null) return;
      const gameId = useGameStore.getState().snapshot?.gameId;
      let active = true;
      function fail(error: unknown) {
        if (!active) return;
        const message = `${label}画心加载失败（${src}）`;
        console.error(message, error);
        setFailed(src);
        useGameStore.getState().pushHint(message, "error");
      }
      const draw = (image: HTMLImageElement, waitingSince?: number) => {
        if (!active) return;
        try {
          if (gameId !== undefined && waitingSince !== undefined)
            recordFrameWork(gameId, "cardDecodeWait", waitingSince);
          const started = performance.now();
          paint(canvas, image, column, row);
          if (gameId !== undefined) recordFrameWork(gameId, "cardPaint", started);
        } catch (error) {
          fail(error);
        }
      };
      const refresh = () => {
        const started = performance.now();
        const image = cardImage(src);
        if (image instanceof Promise) void image.then((ready) => draw(ready, started), fail);
        else draw(image);
      };
      refresh();
      canvas.addEventListener("contextrestored", refresh);
      return () => {
        active = false;
        canvas.removeEventListener("contextrestored", refresh);
        canvas.width = 0;
        canvas.height = 0;
      };
    },
    [src, label, column, row],
  );

  if (failed === src)
    return (
      <span className="card-art-error" role="alert">
        画心加载失败
      </span>
    );
  if (failed !== undefined) setFailed(undefined);
  return (
    <canvas
      ref={attach}
      className={className}
      role={alt === "" ? "presentation" : "img"}
      aria-label={alt === "" ? undefined : alt}
    />
  );
}
