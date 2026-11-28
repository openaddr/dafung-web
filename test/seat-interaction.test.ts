import { expect, it } from "bun:test";
import {
  armDebt,
  armHeroOffer,
  armPhase,
  giveJinnang,
  giveTreasure,
  setCash,
} from "@dafung/core/engine/planter";
import { makeSkillBook } from "@dafung/core/engine/treasures";
import { bankruptcyDecisionOf } from "@dafung/core/room/bankruptcy-decisions";
import { reactionChoicesForSeat } from "@dafung/core/room/reaction-decisions";
import { recruitmentDecisionOf } from "@dafung/core/room/recruitment-decisions";
import { SeatInteraction } from "@dafung/core/protocol/seat-interaction";
import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import { autoSetup, createEngine, MAP } from "../scripts/engine-helpers";

function playingEngine() {
  const engine = createEngine({
    seats: ["蜀", "吴", "魏"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    seed: 67,
    targetNetWorth: MAP.targetNetWorth,
    startingCash: MAP.startingCash,
    startingTreasures: 0,
  });
  autoSetup(engine);
  return engine;
}

it("无界面座位的草选只在发起的决策点有效，重连恢复已提交步骤", () => {
  const engine = playingEngine();
  giveJinnang(engine, 0, ["连环计", "火烧连营", "连环计"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const delivered: { command: PlayerCommand; point: string }[] = [];
  const seat = new SeatInteraction((command, point) => {
    if (command.type !== "useJinnang") throw new Error("本例预期出牌命令");
    delivered.push({ command, point });
    engine.submitCommand(command);
  });
  const frame = (decisionPoint: string) => ({
    snapshot: projectSeatSummary(engine, 0),
    seat: 0,
    interactive: true,
    autopilotOn: false,
    decisionPoint,
    decisionOptions: {
      kind: "playJinnang",
      choices: engine.choicesFor(),
      pendingJinnang: engine.pendingJinnang,
      pendingSkill: engine.pendingSkill,
    } satisfies SeatDecision["decisionOptions"],
  });
  seat.publish(frame("选牌"));
  seat.act({ type: "selectCard", handIndex: 2 });
  expect(delivered).toEqual([]);
  seat.act({ type: "confirm" });
  expect(delivered).toEqual([
    {
      command: { type: "useJinnang", cardId: "连环计", handIndex: 2 },
      point: "选牌",
    },
  ]);

  seat.publish(frame("第一次选首位"));
  seat.act({ type: "toggleTarget", id: 1 });
  const next = frame("重新选首位");
  seat.publish(next);
  expect(seat.view.jinnang?.targets?.selected).toEqual([]);
  expect(seat.act({ type: "toggleTarget", id: 1 }, "第一次选首位")).toMatchObject({
    status: "unavailable",
    reason: "决策点已失效",
  });
  expect(seat.view.jinnang?.canConfirm).toBe(false);
  seat.act({ type: "toggleTarget", id: 2 });
  expect(seat.act({ type: "toggleTarget", id: 0 })).toMatchObject({
    status: "unavailable",
    reason: expect.stringContaining("不能指定自己"),
  });
  expect(seat.view.jinnang?.targets?.selected).toEqual([2]);
  seat.act({ type: "confirm" });

  const second = frame("选择第二位");
  seat.publish(second);
  seat.act({ type: "toggleTarget", id: 1 });
  seat.publish(second, { reconnect: true });
  expect(JSON.parse(JSON.stringify(seat.view)).jinnang).toMatchObject({
    stage: "two-b",
    selectedHandIndex: 2,
    canBack: true,
    canConfirm: true,
    targets: { selected: [1], firstSeat: { id: 2, label: "魏" } },
  });
  expect(delivered).toHaveLength(2);
  seat.publish(
    {
      ...second,
      decisionOptions: {
        ...second.decisionOptions,
        choices: second.decisionOptions.choices.map((choice) =>
          choice.targetSeat === 1 ? { ...choice, available: false, reason: "目标失效" } : choice,
        ),
      },
    },
    { reconnect: true },
  );
  expect(seat.view.jinnang?.targets?.selected).toEqual([]);
  seat.publish(second);
  expect(seat.view.jinnang?.targets?.selected).toEqual([]);
  seat.act({ type: "cancel" });
  expect(delivered.at(-1)).toEqual({
    command: { type: "useJinnang", cardId: "连环计", handIndex: 2, cancel: true },
    point: "选择第二位",
  });
  expect(engine.players[0].jinnangHand).toEqual(["连环计", "火烧连营", "连环计"]);
});

it("招募草选可再点取消，同点重连移除失效名将，换决策点时重置", () => {
  const engine = playingEngine();
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingHeroPick" });
  armHeroOffer(engine, ["zhouyu", "huatuo"]);
  const seat = new SeatInteraction(() => {
    throw new Error("招募草选不应发送指令");
  });
  const decisionOptions = recruitmentDecisionOf(engine);
  const candidate = decisionOptions.options.find((option) => "index" in option && option.available);
  if (candidate === undefined) throw new Error("招募场景缺少合资格候选");
  const frame = {
    snapshot: projectSeatSummary(engine, 0),
    seat: 0,
    interactive: true,
    autopilotOn: false,
    decisionPoint: "招募一",
    decisionOptions,
  };
  const pick = () => seat.act({ type: "selectRecruitment", optionId: candidate.id });
  seat.publish(frame);
  expect(pick()).toEqual({ status: "draft" });
  expect(seat.view.recruitment?.selectedCandidate).toEqual(candidate);
  expect(pick()).toEqual({ status: "draft" });
  expect(seat.view.recruitment?.selectedCandidate).toBeNull();
  pick();
  expect(seat.act({ type: "cancel" })).toEqual({ status: "draft" });
  expect(seat.view.recruitment?.selectedCandidate).toBeNull();

  pick();
  seat.publish(
    {
      ...frame,
      decisionOptions: {
        ...decisionOptions,
        options: decisionOptions.options.map((option) =>
          option.id === candidate.id
            ? { ...option, available: false, reason: "已离开候选" }
            : option,
        ),
      },
    },
    { reconnect: true },
  );
  expect(seat.view.recruitment?.selectedCandidate).toBeNull();
  expect(pick()).toEqual({ status: "unavailable", reason: "已离开候选" });

  seat.publish(frame);
  pick();
  seat.publish({ ...frame, decisionPoint: "招募二" });
  expect(seat.view.recruitment?.selectedCandidate).toBeNull();
});

it("清算摘要按当前库存保留仍可变卖的草选数量", () => {
  const engine = playingEngine();
  armPhase(engine, { activeIndex: 0 });
  setCash(engine, 0, 100);
  armDebt(engine, 1000, null);
  const book = makeSkillBook("jixing");
  const otherBook = makeSkillBook("huogong");
  giveTreasure(engine, 0, [book, book, otherBook]);
  const seat = new SeatInteraction(() => {
    throw new Error("清算草选不应发送指令");
  });
  const publish = (reconnect: boolean) =>
    seat.publish(
      {
        snapshot: projectSeatSummary(engine, 0),
        seat: 0,
        interactive: true,
        autopilotOn: false,
        decisionPoint: "本次清算",
        decisionOptions: bankruptcyDecisionOf(engine),
      },
      { reconnect },
    );
  publish(false);
  for (const { id } of [book, otherBook, book])
    expect(seat.act({ type: "addBankruptcyAsset", asset: { kind: "treasure", id } })).toEqual({
      status: "draft",
    });

  giveTreasure(engine, 0, [book]);
  publish(true);
  expect(seat.view.bankruptcy).toMatchObject({
    selected: [{ kind: "treasure", id: "skillbook-jixing" }],
    selectedValue: 200,
    canConfirm: false,
  });
});

it("受询席选中反应牌位即可识破，其他座位不能代答", () => {
  const engine = playingEngine();
  giveJinnang(engine, 0, ["横征暴敛"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  giveJinnang(engine, 2, []);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛", handIndex: 0 });
  const submitted: PlayerCommand[] = [];
  const seat = new SeatInteraction((command) => {
    if (command.type !== "respondReaction") throw new Error("本例预期反应应答");
    submitted.push(command);
    engine.submitCommand(command);
  });
  const observe = (index: number, point: string | null) =>
    seat.publish({
      snapshot: projectSeatSummary(engine, index),
      seat: index,
      interactive: true,
      autopilotOn: false,
      decisionPoint: point,
      decisionOptions: point === null ? undefined : reactionChoicesForSeat(engine, index),
      reactionDeadlineAt: 4150,
    });
  observe(2, null);
  expect(seat.view.reaction).toMatchObject({ asked: false, playable: [], canRespond: false });
  expect(seat.act({ type: "pass" }).status).toBe("unavailable");
  observe(1, "开窗");
  expect(seat.view.reaction).toMatchObject({
    asked: true,
    answered: false,
    canRespond: true,
    deadlineAt: 4150,
    playable: [{ cardId: "识破诡计", handIndex: 0 }],
  });
  expect(seat.act({ type: "confirm" }).status).toBe("unavailable");
  expect(submitted).toHaveLength(0);
  expect(seat.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
  expect(seat.act({ type: "confirm" }).status).toBe("submitted");
  expect(submitted).toEqual([
    {
      type: "respondReaction",
      seat: 1,
      use: true,
      cardId: "识破诡计",
      handIndex: 0,
    },
  ]);
});
