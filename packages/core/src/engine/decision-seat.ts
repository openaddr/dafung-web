import type { GameEngine } from "./authority";

/** 驱动器在选都期取当前选都席，进入对局后取权威决策归属。 */
export function decisionSeatOf(engine: GameEngine): number {
  return engine.phase === "Setup" ? engine.currentSetupPlayerIndex : engine.decisionOwner;
}
