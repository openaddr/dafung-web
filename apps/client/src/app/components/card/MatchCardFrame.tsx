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
    <div className={classes} data-size={size} {...props}>
      <div className="match-card-frame-art">{art}</div>
      {corner != null && <div className="match-card-frame-corner">{corner}</div>}
      <div className="match-card-frame-name">{name}</div>
      {children}
    </div>
  );
}

interface MatchCardAtlasArtProps {
  src: string;
  alt: string;
  column: 0 | 1 | 2 | 3;
  row: 0 | 1;
}

/** 从 V27 原始 4×2 图集取一格，按画心大小居中裁切。 */
export function MatchCardAtlasArt({ src, alt, column, row }: MatchCardAtlasArtProps) {
  const style = {
    "--card-atlas-url": `url("${src}")`,
    "--card-atlas-position": `${(column * 100) / 3}% ${row * 100}%`,
  } as CSSProperties;
  return <div className="match-card-atlas" role="img" aria-label={alt} style={style} />;
}
