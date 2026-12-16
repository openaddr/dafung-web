import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import "./match-card-frame.css";

interface MatchCardFrameProps extends HTMLAttributes<HTMLDivElement> {
  name: string;
  art: ReactNode;
  corner?: ReactNode;
  size?: "standard" | "detail";
}

/** 竖幅牌面供对局陈列和详情共用。选中和提交由外层控件负责。 */
export function MatchCardFrame({
  name,
  art,
  corner,
  size = "standard",
  className,
  children,
  ...props
}: MatchCardFrameProps) {
  const classes = ["match-card-frame", className].filter(Boolean).join(" ");
  return (
    <div
      className={classes}
      data-size={size}
      data-mark={typeof corner === "string" ? corner : undefined}
      {...props}
    >
      <div className="match-card-frame-art">{art}</div>
      {corner != null && <div className="match-card-frame-corner">{corner}</div>}
      <div
        className="match-card-frame-name"
        style={{ "--characters": name.length } as CSSProperties}
        data-long={name.length > 5 || undefined}
      >
        <span>{name}</span>
      </div>
      {children}
    </div>
  );
}
