// 组件收口：对局动作按钮复用 Base UI Button。
import { Button } from "@base-ui/react/button";
import type { ComponentProps } from "react";
import "./match-actions.css";

export function TargetActionButton({
  variant,
  className = "",
  ...props
}: Omit<ComponentProps<typeof Button>, "className"> & {
  variant?: "primary" | "commit";
  className?: string;
}) {
  return (
    <Button
      {...props}
      type="button"
      data-variant={variant}
      className={`target-action-button ${className}`}
    />
  );
}
