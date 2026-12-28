import { expect, it } from "bun:test";
import { armFirstTrend, armLanding, armPhase, setCash } from "@dafung/core/engine/planter";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { recentReceipts } from "./broadcast-receipts";
import { makeEngine } from "./guanzhong-opening";

const HANZHONG = "prop-hanzhong";

it("恢复开疆拓土时必须保留每席的原有城池和获奖记录", () => {
  const game = makeEngine();
  armPhase(game, { phase: "Playing", round: 8 });
  armFirstTrend(game, "开疆拓土");
  const snapshot = game.snapshot();
  const empty = { openingCities: [], rewardedCity: null };
  for (const expansion of [
    undefined,
    [],
    [{ openingCities: [HANZHONG], rewardedCity: HANZHONG }, empty],
    [{ openingCities: ["prop-missing"], rewardedCity: null }, empty],
    [{ openingCities: [], rewardedCity: "prop-missing" }, empty],
  ])
    expect(() =>
      makeEngine().restoreFromSnapshot({
        ...snapshot,
        trend: { ...snapshot.trend!, expansion },
      }),
    ).toThrow(/开疆拓土/);
});

it("开疆拓土买下汉中须先付清城价，额外奖励另记一笔", () => {
  const game = makeEngine();
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingDecision", round: 8 });
  armFirstTrend(game, "开疆拓土");
  armLanding(game, { kind: "PropertyAvailable", propertyId: HANZHONG });
  setCash(game, 0, 2300);

  expect(game.submitCommand({ type: "buyProperty" })).toBeUndefined();
  expect(game.findOwner(HANZHONG)).toBe(game.players[0]);
  expect(game.players[0].cash).toBe(500);
  expect(
    game.gameEvents.filter((e) => e.kind === "propertyBought" || e.kind === "cashChanged"),
  ).toMatchObject([
    { kind: "propertyBought", seat: 0, price: 2300 },
    { kind: "cashChanged", seat: 0, reason: "trend-expansion", delta: 500 },
  ]);
  expect(
    readWarReport(game.snapshot().log).filter(({ brief }) => brief.includes("汉中")),
  ).toMatchObject([
    { brief: expect.stringContaining("2300 两") },
    { brief: expect.stringMatching(/开疆拓土.*500 两/) },
  ]);
  expect(recentReceipts(game).filter(({ kind }) => kind === "city")).toMatchObject([
    {
      cash: [
        { seat: 0, kind: "purchase", amount: -2300 },
        { seat: 0, kind: "expansion", amount: 500, cashAfter: 500 },
      ],
    },
  ]);
});
