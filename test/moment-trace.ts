import type { GameEngine } from "@dafung/core/engine/authority";
import type { GameMoment, MomentCtx } from "@dafung/core/engine/timing";

type MomentEntry = { moment: GameMoment; ctx: MomentCtx };

/** 只记录当前引擎的时机。保留派发前的上下文，技能仍使用原对象结算。 */
export function recordMomentCtx(engine: GameEngine): MomentEntry[] {
  const entries: MomentEntry[] = [];
  const dispatch = engine.dispatchMoment.bind(engine);
  engine.dispatchMoment = (moment, ctx) => {
    entries.push({ moment, ctx: structuredClone(ctx) });
    dispatch(moment, ctx);
  };
  return entries;
}

export function momentSequence(entries: readonly MomentEntry[]): GameMoment[] {
  return entries.map(({ moment }) => moment);
}
