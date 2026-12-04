// 组件收口:shadcn Native Select，保留安卓原生选择器，项目 token 控制触区和配色。
import type { ComponentProps } from "react";
import { cn } from "@app/utils/cn";

export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      data-slot="native-select"
      className={cn(
        "min-w-0 rounded border border-input bg-background px-2 py-1 text-foreground min-h-(--touch-target) focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40",
        className,
      )}
      {...props}
    />
  );
}
