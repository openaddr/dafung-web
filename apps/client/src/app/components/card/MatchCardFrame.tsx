import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

interface MatchCardFrameProps extends HTMLAttributes<HTMLDivElement> {
  name: string;
  art: ReactNode;
  corner?: ReactNode;
  size?: "standard" | "detail" | "trace";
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
  const split = name.length > 5 ? Math.floor(name.length / 2) : 0;
  return (
    <div
      className={classes}
      data-size={size}
      data-mark={typeof corner === "string" ? corner : undefined}
      {...props}
    >
      <div className="match-card-frame-art">{art}</div>
      {size !== "trace" && (
        <>
          {corner != null && <div className="match-card-frame-corner">{corner}</div>}
          <div
            className="match-card-frame-name"
            style={{ "--characters": name.length } as CSSProperties}
            data-long={split > 0 || undefined}
          >
            <span>
              {split > 0 && <span>{name.slice(0, split)}</span>}
              {name.slice(split)}
            </span>
          </div>
        </>
      )}
      {children}
    </div>
  );
}
