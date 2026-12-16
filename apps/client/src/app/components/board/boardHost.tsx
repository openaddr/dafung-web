// 路迹、圆棋与局部特效各自合成，矩阵由 BoardView 在同一拍交给所有宿主。
import { memo } from "react";

export const BoardHost = memo(function BoardHost({
  id,
  className,
  children,
  decorative = true,
}: {
  /** 宿主 id(=原 SVG 层 g 的 id,如 bv-tokens/bv-fx/bv-flow——useMarch 等
   *  querySelector 消费者的 DOM 契约保号)。 */
  id: string;
  className?: string;
  children?: React.ReactNode;
  decorative?: boolean;
}) {
  return (
    <div
      id={id}
      className={className ? `bv-bhost ${className}` : "bv-bhost"}
      aria-hidden={decorative}
    >
      {children}
    </div>
  );
});
