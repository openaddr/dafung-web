// 普通类名直接拼接，Base UI 的状态类名交给原语在渲染时求值。
type ClassName = string | undefined | false;
type StateClass<S> = (state: S) => string | undefined;

export function cn(...classes: ClassName[]): string;
export function cn<S>(...classes: (ClassName | StateClass<S>)[]): string | StateClass<S>;
export function cn<S>(...classes: (ClassName | StateClass<S>)[]) {
  if (classes.some((value) => typeof value === "function"))
    return (state: S) =>
      cn(...classes.map((value) => (typeof value === "function" ? value(state) : value)));
  return classes.filter(Boolean).join(" ");
}
