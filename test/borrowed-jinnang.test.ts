import { expect, it } from "bun:test";
import { JINNANG_DECK_LIST } from "@dafung/core/engine/jinnang";
import { armPhase, giveJinnang, placePlayer, setJinnangPiles } from "@dafung/core/engine/planter";
import { findHolding } from "@dafung/core/engine/player";
import { prepareEmptyHands } from "./guanzhong-opening";
import { remainingJinnang } from "./jinnang-hand";
import { answerRoundSkillDraft } from "./round-skill-answers";

it("拆掉仅扣盾后借来的投石，城主空手且本轮不再借箭，次轮洗回后可再借", () => {
  const game = prepareEmptyHands(
    7,
    [..."魏蜀吴汉晋楚"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  const attacker = game.roundAnchor;
  const target = (attacker + 1) % 6;
  const owner = game.players[target];
  const city = game.board.at(owner.capitalIndex);
  game.gainSkill(target, "caochuanjiejian");
  placePlayer(game, attacker, city.index);
  giveJinnang(game, target, ["布防"]);
  // 另一席始终可拆，城主空手时仍能进入目标段核对候选。
  giveJinnang(game, (attacker + 2) % 6, ["寻宝"]);
  giveJinnang(game, attacker, ["投石", "过河拆桥", "过河拆桥", "冲车", "冲车"]);
  const hands = () => game.players.flatMap((p) => p.jinnangHand);
  const old = remainingJinnang(game);
  setJinnangPiles(game, [], old);

  function checkPile(discard: string[]) {
    expect(game.jinnangDiscard).toEqual(discard);
    const handCount = game.players.reduce((n, p) => n + p.jinnangHandCount, 0);
    expect(game.jinnangDeckCount + discard.length + handCount).toBe(JINNANG_DECK_LIST.length);
    expect([...game.jinnangDeck, ...game.jinnangDiscard, ...hands()].sort()).toEqual(
      [...JINNANG_DECK_LIST].sort(),
    );
  }
  function play(cardId: string, id: number) {
    const cmd = { type: "useJinnang", cardId } as const;
    expect(game.submitCommand(cmd)).toBeUndefined();
    expect(game.submitCommand({ ...cmd, targets: [id] })).toBeUndefined();
  }
  const dismantle = { type: "useJinnang", cardId: "过河拆桥" } as const;
  function selectDismantle(available: boolean) {
    expect(game.submitCommand(dismantle)).toBeUndefined();
    expect(game.choicesFor().find((c) => c.targetSeat === target)).toMatchObject({ available });
  }

  armPhase(game, { activeIndex: target, turnPhase: "AwaitingJinnang" });
  play("布防", city.index);
  checkPile([...old, "布防"]);
  armPhase(game, { activeIndex: attacker, turnPhase: "AwaitingJinnang" });
  selectDismantle(false);
  expect(game.submitCommand({ ...dismantle, cancel: true })).toBeUndefined();
  play("投石", city.index);
  expect(findHolding(owner, city.propertyId)).toMatchObject({
    defense: 40,
    shield: [{ points: 3 }],
  });
  expect(owner.jinnangHand).toEqual(["投石"]);
  checkPile([...old, "布防"]);
  selectDismantle(true);
  expect(game.submitCommand({ ...dismantle, targets: [target] })).toBeUndefined();
  expect(owner.jinnangHand).toBeEmpty();
  selectDismantle(false);
  expect(game.submitCommand({ ...dismantle, cancel: true })).toBeUndefined();
  checkPile([...old, "布防", "过河拆桥", "投石"]);
  play("冲车", city.index);
  expect(owner.jinnangHand).toBeEmpty();
  checkPile([...old, "布防", "过河拆桥", "投石", "冲车"]);

  armPhase(game, { activeIndex: (attacker + 5) % 6, turnPhase: "AwaitingDecision" });
  expect(game.submitCommand({ type: "endDecision" })).toBeUndefined();
  if (game.turnPhase === "AwaitingRoundSkillDraft") answerRoundSkillDraft(game);
  expect(game.round).toBe(2);
  expect(game.jinnangDeckCount).toBe(JINNANG_DECK_LIST.length - 5);
  checkPile([]);
  play("冲车", city.index);
  expect(owner.jinnangHand).toEqual(["冲车"]);
  checkPile([]);
});
