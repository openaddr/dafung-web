import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armLanding,
  armPhase,
  giveJinnang,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { unownedRoute } from "./city-route";

/** 三席各投石一次，停在猛攻最后一席的落格抉择。 */
export function prepareContestDuel(g: GameEngine) {
  const last = (g.roundAnchor + 2) % 3;
  armPhase(g, { turnPhase: "AwaitingDecision", activeIndex: last, round: 7, turnNumber: 21 });
  armFirstTrend(g, "猛攻时刻");
  for (const seat of g.players.keys()) giveJinnang(g, seat, []);
  setJinnangPiles(g, Array(20).fill("投石"), []);
  g.submitCommand({ type: "endDecision" });
  for (let i = 0; i < 3; i++) {
    const target = g.players[(g.activeIndex + 1) % 3].capitalIndex;
    giveJinnang(g, g.activeIndex, ["投石"]);
    placePlayer(g, g.activeIndex, target);
    armPhase(g, { turnPhase: "AwaitingJinnang" });
    g.submitCommand({ type: "useJinnang", cardId: "投石" });
    g.submitCommand({ type: "useJinnang", cardId: "投石", targets: [target] });
    armPhase(g, { turnPhase: "AwaitingDecision" });
    g.submitCommand({ type: "endDecision" });
  }
  const [land] = unownedRoute(g, 1);
  armPhase(g, { turnPhase: "AwaitingDecision", activeIndex: last });
  armLanding(g, { kind: "PropertyAvailable", propertyId: land.propertyId });
  return last;
}
