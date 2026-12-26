// 组件收口：手册的卡面选择按钮沿用器物豁免。
// 手册通过按钮打开卡牌详情，牌面只负责展示。圆角让焦点轮廓贴合卡角。
import type { ButtonHTMLAttributes, ReactNode } from "react";

export function SelectableFaceButton({
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & { children: ReactNode }) {
  return (
    <button
      type="button"
      {...rest}
      className="block rounded-[7px] border-0 bg-transparent p-0 outline-offset-2 transition"
    >
      {children}
    </button>
  );
}
