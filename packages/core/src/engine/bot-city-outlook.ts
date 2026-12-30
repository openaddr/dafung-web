import type { GameEngine } from "./authority";
import { capitalSupplyAmountOf, cityIncomeOf } from "./city-income";
import { skillDieFaces } from "./skills";

/** 按当前骰面均值估算绕行一圈的轮数，不预读行军、拦停或额外回合。 */
export function roundsPerLap(engine: GameEngine, seat: number) {
  const meanSteps = (skillDieFaces(engine, seat) + 1) / 2;
  return engine.board.count / meanSteps;
}

export function incomePerLap(engine: GameEngine, seat: number, propertyId: string, level: number) {
  const def = engine.catalog.get(propertyId);
  if (def === null) throw new Error(`电脑估算城池收入：${propertyId} 不在目录`);
  if (engine.board.at(engine.players[seat].capitalIndex).propertyId === propertyId)
    return capitalSupplyAmountOf(def, level);
  return cityIncomeOf(def, level) * roundsPerLap(engine, seat);
}

/** 按现有守城收益和回都补给，取最早能达标的席。全桌没有固定收入时无有限上界。 */
export function lapsToTarget(engine: GameEngine) {
  let laps = Infinity;
  for (const [seat, player] of engine.players.entries()) {
    if (player.isBankrupt) continue;
    const gap = engine.targetNetWorth - player.cash;
    if (gap <= 0) return 0;
    const income = player.properties.reduce(
      (sum, h) => sum + incomePerLap(engine, seat, h.propertyId, h.level),
      0,
    );
    if (income > 0) laps = Math.min(laps, gap / income);
  }
  return laps;
}
