import { expect, it, spyOn } from "bun:test";
import {
  GameDiagnosticTimeline,
  type GameDiagnosticTimelineState,
} from "@app/game-diagnostic-timeline";

const scene: GameDiagnosticTimelineState = {
  turn: {
    phase: "Playing",
    setupPhase: "Done",
    turnPhase: "Roll",
    round: 1,
    turnNumber: 2,
    activeIndex: 0,
    decisionOwner: 0,
  },
  decision: {
    capitalChoices: null,
    choices: [],
    reaction: null,
    reactionSeq: null,
    reactionDeadlineAt: null,
    pendingLand: null,
    pendingDebt: null,
    treasureVisitor: null,
    pendingJinnang: null,
    pendingSkill: null,
  },
  interaction: {
    seat: 0,
    interactive: true,
    selfPresenting: false,
    pending: false,
    fxBusy: false,
    autopilotOn: false,
  },
  connection: null,
  controls: {
    capital: "hidden",
    jinnang: "hidden",
    reaction: "hidden",
    decisionScroll: "hidden",
    target: null,
    peeking: false,
    preparing: false,
  },
};
it("时间线淘汰整条记录后保留重建起点，迟到的接收证据按实际时间入列", () => {
  using clock = spyOn(performance, "now").mockReturnValue(100);
  const timeline = new GameDiagnosticTimeline(scene);
  clock.mockReturnValue(110);
  timeline.observe({ turn: { ...scene.turn, turnPhase: "AwaitingDecision" } });
  timeline.record({ kind: "authorityLog", source: "tail", offset: 1, count: 1, at: 108 });
  for (let index = 0; index < 512; index++) {
    timeline.record({ kind: "error", at: 120 + index, message: `错误 ${index}` });
  }
  timeline.record({ kind: "authorityLog", source: "tail", offset: 2, count: 1, at: 124.5 });
  timeline.record({ kind: "authorityLog", source: "tail", offset: 3, count: 1, at: 118 });
  clock.mockReturnValue(700);

  const dump = timeline.collect();
  expect(dump).toMatchObject({
    startedAt: 100,
    capturedAt: 700,
    baseline: { at: 120, state: { turn: { turnPhase: "AwaitingDecision" } } },
    omitted: 4,
  });
  expect(dump.events).toHaveLength(512);
  expect(dump.events.slice(0, 6).map(({ at }) => at)).toEqual([121, 122, 123, 124, 124.5, 125]);
  expect(dump.events.at(-1)?.at).toBe(631);
});

it("长局滚动后仍能区分升级声开播、静音、故障和连用同一录音，早期异常归回发生时的回合", () => {
  using clock = spyOn(performance, "now").mockReturnValue(100);
  const timeline = new GameDiagnosticTimeline(scene);
  const sound = { kind: "audio", sound: "upgrade" } as const;
  const failed = {
    ...sound,
    stage: "end",
    reason: "failed",
    at: 101,
    instanceId: 1,
    failure: { source: "media", code: 3, clip: "a.ogg", message: "解码中断" },
  } as const;
  timeline.record(failed);
  timeline.record({ ...sound, stage: "start", at: 105, instanceId: 2, clip: "b.ogg" });
  timeline.record({ ...sound, stage: "start", at: 125, instanceId: 3, clip: "b.ogg" });
  timeline.record({ ...sound, stage: "end", reason: "replaced", at: 142, instanceId: 2 });
  timeline.record({ ...sound, stage: "end", reason: "natural", at: 149, instanceId: 3 });
  timeline.record({ ...sound, stage: "end", reason: "muted", at: 153, instanceId: 4 });
  clock.mockReturnValue(155);
  timeline.observe({ turn: { ...scene.turn, turnNumber: 3 } });
  timeline.record({ ...failed, at: 180, instanceId: 5 });
  timeline.record({
    kind: "command",
    id: 7,
    command: "endDecision",
    stage: "blocked",
    reason: "尚未轮到",
    at: 181,
  });
  for (let i = 0; i < 512; i++) {
    timeline.record({ kind: "authorityLog", source: "tail", at: 200 + i, offset: i, count: 1 });
  }
  clock.mockReturnValue(800);
  const dump = timeline.collect();
  expect(dump.events[0].at).toBe(200);
  expect(dump.history).toMatchObject({
    peak: 2,
    sounds: {
      upgrade: {
        instances: 5,
        started: 2,
        shortestGapMs: 20,
        repeated: 1,
        clips: { "b.ogg": 2 },
        ends: { failed: 2, muted: 1, natural: 1, replaced: 1 },
      },
    },
    earlier: [
      { count: 2, round: 1, turn: 2, event: failed, last: { at: 180, turn: 3, id: 5 } },
      { count: 1, turn: 3, event: { kind: "command", id: 7, reason: "尚未轮到" } },
    ],
    omitted: 0,
  });
});

it("大量不同报错不会挤掉第一条音效失败和命令拒绝，超出分组的次数可查", () => {
  using clock = spyOn(performance, "now").mockReturnValue(0);
  const timeline = new GameDiagnosticTimeline(scene);
  for (let i = 0; i < 70; i++) timeline.record({ kind: "error", message: `超时 ${i}`, at: i + 1 });
  timeline.record({
    kind: "audio",
    sound: "upgrade",
    stage: "end",
    reason: "failed",
    instanceId: 34,
    at: 90,
    failure: { source: "media", clip: "a.ogg", code: 3, message: "解码失败" },
  });
  timeline.record({
    kind: "command",
    stage: "result",
    command: "endDecision",
    id: 16,
    outcome: "rejected",
    reason: "过期",
    at: 91,
  });
  for (let i = 0; i < 512; i++)
    timeline.record({ kind: "authorityLog", source: "tail", at: 100 + i, offset: i, count: 1 });
  clock.mockReturnValue(700);
  const { earlier, omitted } = timeline.collect().history!;
  expect(omitted).toBeGreaterThan(0);
  expect(earlier.length + omitted).toBe(72);
  expect(earlier.slice(-2).map((row) => row.event.kind)).toEqual(["audio", "command"]);
});
