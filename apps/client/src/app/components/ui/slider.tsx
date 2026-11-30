// shadcn base-vega 的单滑块接线，控制区和配色沿用项目主题。
import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { cn } from "@app/utils/cn";

export function Slider({
  className,
  label,
  ...props
}: SliderPrimitive.Root.Props<number> & { label: string }) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn("w-full", className)}
      thumbAlignment="edge"
      {...props}
    >
      <SliderPrimitive.Control
        data-slot="slider-control"
        className="relative flex min-h-(--touch-target) w-full touch-none items-center select-none data-disabled:opacity-50"
      >
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative h-1.5 w-full overflow-hidden rounded-full bg-input"
        >
          <SliderPrimitive.Indicator data-slot="slider-range" className="h-full bg-primary" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          aria-label={label}
          className="block size-4 shrink-0 rounded-full border border-primary bg-foreground shadow-sm outline-none has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50"
        />
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}
