import type { GameEngine } from "@dafung/core/engine/authority";
import { setTreasureDeck } from "@dafung/core/engine/planter";

/** 按指定顺序从本局牌堆取出珍宝，同名多件各取一个实例。 */
export function takeTreasures(engine: GameEngine, ...names: string[]) {
  const deck = [...engine.treasureDeck];
  const items = names.map((name) => {
    const index = deck.findIndex((item) => item.name === name);
    if (index < 0) throw new Error(`本局牌堆缺少「${name}」`);
    return deck.splice(index, 1)[0];
  });
  setTreasureDeck(engine, deck);
  return items;
}

/** 探宝只留两枚玉玺，分别跟踪抽中的一枚和留在牌堆的一枚。 */
export function setSealPair(engine: GameEngine) {
  const seals = engine.treasureDeck.filter(({ name }) => name === "传国玉玺").slice(0, 2);
  if (seals.length !== 2) throw new Error("本局牌堆不足两枚传国玉玺");
  setTreasureDeck(engine, seals);
  return seals;
}
