import { expect, it } from "bun:test";
import { act } from "react";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { BoardCityTargets } from "@app/components/board/BoardCityTargets";
import { computeBoardLayout } from "@app/components/board/board-viewport";
import { citySceneOf } from "@app/components/board/city-scene";
import { TESTIDS } from "@app/screens/game/testids";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

it("换席后城楼仍是上批贴图时，图上序号立即跟随本席候选并撤下旧印", async () => {
  const map = loadMap(guanzhong);
  const game = new GameEngine(map.board, map.catalog, createDice(7), {
    seats: ["魏", "蜀"].map((name) => ({ name, guohao: name, isBot: false })),
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: 0,
    seed: 7,
  });
  game.beginCapitalSelection();
  const readCities = () => {
    const snapshot = projectSeatSummary(game, game.currentSetupPlayerIndex);
    const cities = readSeatBoard(snapshot.players, map).cities.map(citySceneOf);
    snapshot.offeredCapitals.forEach((index, order) => {
      cities[index].state.capitalCandidateOrder = order + 1;
    });
    return cities;
  };
  const painted = readCities();
  const previous = [...game.offeredCapitals];
  expect(game.pickCapital(game.currentSetupPlayerIndex, previous[0]).ok).toBe(true);
  const layout = computeBoardLayout(map.board, { mapId: "guanzhong", width: 293, height: 286 });
  ensureHappyDom();
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <svg>
          <BoardCityTargets layout={layout} cities={readCities()} paintedCities={painted} />
        </svg>,
      ),
    );
    const seals = (index: number) =>
      host.querySelector(TESTIDS.city(index))!.textContent.match(/[壹贰叁]/g);
    expect(game.offeredCapitals.map(seals)).toEqual([["壹"], ["贰"], ["叁"]]);
    expect(previous.map(seals)).toEqual([null, null, null]);
  } finally {
    act(() => root.unmount());
    await releaseHappyDom();
  }
});
