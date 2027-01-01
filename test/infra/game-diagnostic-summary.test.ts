import { expect, test } from "bun:test";
import type { LogEvent } from "@dafung/core/engine/model";
import { formatGameDiagnosticFile } from "@app/diagExport";
import type { FrameDiagDump } from "@app/frameDiag";
import type { ArchivedGame, GameDiagnosticCapture } from "@app/game-diagnostic-record";
import { formatGameDiagnosticSummary } from "@app/game-diagnostic-summary";
import type {
  GameDiagnosticTimelineEvent,
  GameDiagnosticTimelineState,
} from "@app/game-diagnostic-timeline";

const timeOrigin = 1_800_000_000_000;
const ctx = { marching: 0, coinRains: 0, seals: 0, cashFlies: 0, jinnangLines: 0, pulses: 0 };
const scene: GameDiagnosticTimelineState = {
  turn: {
    phase: "Playing",
    setupPhase: "Done",
    turnPhase: "AwaitingJinnang",
    round: 2,
    turnNumber: 7,
    activeIndex: 1,
    decisionOwner: 1,
  },
  decision: {
    pendingLand: null,
    choices: [{ id: "兵粮寸断", available: true }],
    capitalChoices: null,
    reaction: null,
    pendingDebt: null,
    treasureVisitor: null,
    pendingJinnang: null,
    pendingSkill: null,
    reactionSeq: null,
    reactionDeadlineAt: null,
  },
  interaction: {
    seat: 1,
    interactive: true,
    selfPresenting: false,
    pending: false,
    fxBusy: false,
    autopilotOn: false,
  },
  controls: {
    capital: "hidden",
    jinnang: "available",
    reaction: "hidden",
    decisionScroll: "hidden",
    target: null,
    peeking: false,
    preparing: false,
  },
  connection: { roomId: "DIAG", status: "open", failure: null },
};

function archivedGame(capture: GameDiagnosticCapture): ArchivedGame {
  return {
    appVersion: capture.appVersion,
    archiveFailures: [],
    capture,
    gameId: "selected-game",
    lastPlayedAt: capture.capturedAt,
    log: null,
    logCount: 0,
    mapId: "guanzhong",
    mode: "online",
  };
}

function captureOf(
  details: Pick<GameDiagnosticCapture, "perf" | "timeline">,
): GameDiagnosticCapture {
  return {
    appVersion: "2026.11.92",
    capturedAt: timeOrigin + 221_000,
    device: { ua: "Android WebView", dpr: 2, viewport: { w: 844, h: 390 } },
    client: {
      ...scene.turn,
      ...scene.interaction,
      pendingLand: null,
      choices: scene.decision.choices,
      capitalChoices: null,
      reaction: null,
      lastLandOutcomeKind: null,
      lastLandOutcomeProperty: null,
    },
    connection: scene.connection,
    errors: [],
    ...details,
  };
}

test("保存文件逐条保留卡顿与演出计数，状态只写变化，选项清空和断开连接仍可辨", () => {
  const changed = { ...scene.decision, choices: [], pendingLand: null };
  const capture = captureOf({
    timeline: {
      timeOrigin,
      startedAt: 1000,
      capturedAt: 5000,
      omitted: 0,
      authorityAnchorBeforeStart: null,
      baseline: { at: 1000, state: scene },
      events: [
        { kind: "state", at: 1010, changes: { decision: changed, connection: null } },
        {
          kind: "state",
          at: 1030,
          changes: { decision: scene.decision, connection: scene.connection },
        },
      ],
    },
    perf: {
      timeOrigin,
      startedAt: 1000,
      stoppedAt: 5000,
      loafSupported: false,
      windows: [],
      slowFrames: [],
      jank: [
        { t: 1060, deltaMs: 60.25, ctx: { ...ctx, marching: 2, seals: 3, cashFlies: 1 } },
        { t: 1250, deltaMs: 190, ctx },
      ],
    },
  });
  const text = formatGameDiagnosticFile(archivedGame(capture));
  const { timeline, perf } = JSON.parse(text.split("\n【采集明细】\n")[1]);
  expect(timeline.events.map((event: { changes: unknown }) => event.changes)).toEqual([
    { decision: { choices: [] }, connection: null },
    { decision: { choices: scene.decision.choices }, connection: scene.connection },
  ]);
  expect(timeline.baseline.state).toEqual(scene);
  expect(perf.jankColumns).toEqual([
    "t",
    "deltaMs",
    "marching",
    "coinRains",
    "seals",
    "cashFlies",
    "jinnangLines",
    "pulses",
  ]);
  expect(perf.jank).toEqual([
    [1060, 60.25, 2, 0, 3, 1, 0, 0],
    [1250, 190, 0, 0, 0, 0, 0, 0],
  ]);
  expect(text).toContain("留存的最大卡顿为 190 毫秒");
});

test("完整文件与限长摘要保留滚出时间线的重窗现场，按同窗最长工作区分同步和等待", () => {
  const heavy: FrameDiagDump["windows"][number] = {
    t0: 6000,
    t1: 11000,
    frames: 105,
    omittedFrames: 0,
    p50: 28,
    p95: 75,
    max: 310,
    jankCount: 21,
    jankMs: 1750,
    over300Count: 2,
    longTasks: 4,
    longTaskMs: 330,
    loafCount: 1,
    loafScriptMs: null,
    loafStyleLayoutMs: 20,
    longestWork: {
      archive: { startTime: 7000, duration: 1, count: 3, totalMs: 2 },
      boardCommitWait: { startTime: 7120, duration: 98, count: 1, totalMs: 98 },
      fold: { startTime: 7110, duration: 48, count: 5, totalMs: 110 },
    },
    ctx,
    scene: {
      turn: { ...scene.turn, decisionOwner: 2 },
      pending: ["待应答"],
      connection: "closed",
      turns: [{ ...scene.turn, at: 7200, turnPhase: "Roll" }],
      commands: [
        {
          at: 7110,
          id: 41,
          command: "useJinnang",
          stage: "result",
          outcome: "accepted",
          logOffset: 214,
        },
      ],
      attacks: [
        {
          at: 7120,
          card: "火烧连营",
          reason: "命中",
          motion: { host: "harmony", media: false, reduced: false, animator: null },
        },
      ],
      burning: [{ at: 7160, tileIndex: 7 }],
      settlements: [{ at: 7300, source: "守城", seats: 3 }],
      peak: { t: 7350, deltaMs: 310, ctx },
      omitted: 0,
    },
  };
  const game = archivedGame(
    captureOf({
      timeline: {
        timeOrigin,
        startedAt: 1000,
        capturedAt: 16000,
        omitted: 600,
        baseline: { at: 11500, state: scene },
        authorityAnchorBeforeStart: null,
        events: [],
      },
      perf: {
        startedAt: 1000,
        stoppedAt: 16000,
        timeOrigin,
        loafSupported: true,
        longTaskSupported: true,
        firstWindow: { ...heavy, t0: 1000, t1: 6000, scene: undefined, longestWork: {}, max: 400 },
        worstWindow: { ...heavy, t0: 1000, t1: 6000, scene: undefined, longestWork: {}, max: 400 },
        heavyWindows: [heavy],
        windows: [heavy],
        totals: { frames: 210, jankCount: 42, over300Count: 4 },
        jank: [],
        slowFrames: [
          { t: 7100, durMs: 250, scriptMs: null, styleLayoutMs: 20 },
          { t: 12000, durMs: 60, scriptMs: 0, styleLayoutMs: 0 },
        ],
      },
    }),
  );
  const perf = JSON.parse(formatGameDiagnosticFile(game).split("\n【采集明细】\n")[1]).perf;
  expect(perf.heavyWindows).toEqual([heavy]);
  const lines = Array.from({ length: 50 }, (_, index): LogEvent => ({
    ts: timeOrigin + index,
    round: 2,
    turn: 7,
    player: null,
    category: "system",
    detail: "",
    brief: `日志 ${index} ${"长安".repeat(95)}`,
  }));
  game.log = { capturedAt: timeOrigin + 16000, lines };
  game.logCount = lines.length;
  const summary = formatGameDiagnosticSummary(game);
  expect(summary.length).toBeLessThanOrEqual(8000);
  expect(summary.match(/^5000 10000 [^\n]*1\/\?\/20 [^\n]*21\/1750\/2 重窗1$/gmu)).toHaveLength(1);
  expect(summary).toContain("超50ms 42 次 · 超300ms 4 次");
  expect(summary).toContain("6100 250 ? 20");
  expect(summary).toContain("11000 60 0 0");
  expect(summary).toContain(
    "起始 2/7 Playing/AwaitingJinnang 行动座1 决策座2 · 待操作 待应答 · 连接 已断开",
  );
  expect(summary).toContain("命令 #41 用锦囊 已受理 日志 #214");
  expect(summary).toContain("6200 2/7 Playing/Roll");
  expect(summary).toContain("6120 火烧连营·命中");
  expect(summary).toContain("6160 燃烧 格7");
  expect(summary).toContain("6300 守城归账 3席");
  expect(summary).toContain("同步 fold 6110+48（5次共110）");
  expect(summary).toContain("等待 boardCommitWait 6120+98（1次共98）");
});

test("长局摘要保留完整操作、近期错误和最重卡顿两侧的证据，按重建现场节选", () => {
  const at = 10_000;
  const latestAt = 220_000;
  const worst = { t: at + 500, deltaMs: 1800.2, ctx: { ...ctx, marching: 1 } };
  const firstWindow = {
    t0: 1000,
    t1: 6000,
    visibility: "visible" as const,
    frames: 250,
    omittedFrames: 0,
    p50: 20,
    p95: 20,
    max: 20,
    jankCount: 0,
    jankMs: 0,
    longTasks: 0,
    longTaskMs: 0,
    loafCount: 0,
    loafScriptMs: 0,
    loafStyleLayoutMs: 0,
    ctx,
  };
  const measured = formatGameDiagnosticSummary(
    archivedGame(
      captureOf({
        perf: {
          startedAt: 1000,
          stoppedAt: 6000,
          loafSupported: false,
          firstWindow,
          worstWindow: firstWindow,
          windows: [firstWindow],
          heavyWindows: [],
          totals: { frames: 250, jankCount: 0, over300Count: 0 },
          jank: [],
          slowFrames: [],
        },
      }),
    ),
  );
  expect(measured).toContain("重窗 0 个");
  expect(measured).toContain("前台帧距 250 个 · 超50ms 0 次 · 超300ms 0 次");
  const events: GameDiagnosticTimelineEvent[] = [
    {
      kind: "state",
      at: 3_000,
      changes: { turn: { ...scene.turn, round: 3, turnNumber: 12, activeIndex: 0 } },
    },
    { kind: "audio", stage: "start", instanceId: 20, sound: "cityHit", at },
    {
      kind: "state",
      at: at + 200,
      changes: { controls: { ...scene.controls, jinnang: "hidden" } },
    },
    {
      kind: "audio",
      stage: "end",
      instanceId: 20,
      sound: "cityHit",
      reason: "background",
      at: at + 500,
    },
    ...Array.from({ length: 280 }, (_, index) => ({
      kind: "authorityLog" as const,
      source: "tail" as const,
      at: 20_000 + 100 * index,
      offset: index + 3,
      count: 1,
    })),
    {
      kind: "command",
      stage: "sent",
      id: 77,
      command: "useJinnang",
      at: latestAt,
    },
    {
      kind: "state",
      at: latestAt + 30,
      changes: { connection: { roomId: "DIAG", status: "calibrating", failure: null } },
    },
    {
      kind: "command",
      stage: "result",
      id: 77,
      command: "useJinnang",
      outcome: "rejected",
      reason: "本座的决策窗已关闭",
      at: latestAt + 60,
    },
    {
      kind: "state",
      at: latestAt + 61,
      changes: {
        controls: { ...scene.controls, jinnang: "hidden", decisionScroll: "available" },
      },
    },
    { kind: "error", at: latestAt + 65, message: "提交后未出现操作入口" },
    ...Array.from({ length: 115 }, (_, index) => {
      const on = index % 2 === 0;
      return {
        kind: "state" as const,
        at: latestAt + 70 + index,
        changes: {
          turn: { ...scene.turn, turnNumber: index + 13, decisionOwner: on ? 0 : 1 },
          interaction: {
            ...scene.interaction,
            interactive: !on,
            selfPresenting: on,
            pending: on,
            autopilotOn: on,
          },
        },
      };
    }),
    { kind: "command", stage: "sent", id: 78, command: "endDecision", at: latestAt + 200 },
  ];
  const game = archivedGame(
    captureOf({
      timeline: {
        timeOrigin,
        startedAt: 1000,
        capturedAt: 221_000,
        baseline: { at: 2000, state: scene },
        authorityAnchorBeforeStart: {
          kind: "authorityLog",
          at: 980,
          source: "snapshot",
          offset: 0,
          count: 3,
        },
        events,
        omitted: 7,
      },
      perf: {
        startedAt: 1000,
        stoppedAt: 221_000,
        timeOrigin,
        opening: {
          entry: "again",
          enteredAt: 1000,
          mountedAt: 1100,
          boardReadyAt: 1240,
          revealedAt: 1250,
          frameAt: 1265,
          candidatesAt: 1250,
          decision: { kind: "pickCapital", at: 1350 },
          selectedAt: 1470,
          work: {
            cityDecodeWait: { startTime: 1130, duration: 100, count: 2, totalMs: 110 },
            cityPaint: { startTime: 1230, duration: 5, count: 2, totalMs: 7 },
          },
        },
        loafSupported: false,
        longTaskSupported: true,
        initialVisibility: "visible",
        visibility: [
          { type: "hidden", t: at + 510 },
          { type: "visible", t: at + 800 },
          { type: "first-frame", t: at + 820, waitMs: 20 },
        ],
        omitted: { jank: 1, windows: 8, slowFrames: 0, visibility: 0 },
        worstJank: worst,
        jank: [{ t: latestAt + 50, deltaMs: 71, ctx }],
        slowFrames: [],
        firstWindow,
        worstWindow: {
          ...firstWindow,
          t0: 6000,
          t1: at + 510,
          frames: 88,
          p50: 17,
          p95: 17.8,
          max: worst.deltaMs,
          jankCount: 2,
          jankMs: 1900.5,
        },
        windows: [{ ...firstWindow, t0: 200_000, t1: 205_000 }],
      },
    }),
  );
  const log = Array.from({ length: 75 }, (_, index) => ({
    ts: timeOrigin + index,
    round: 3,
    turn: 12,
    player: null,
    category: "system" as const,
    detail: "",
    brief: `玩法条目 ${index} ${"长安军情".repeat(60)} 整行结束`,
  }));
  game.log = { capturedAt: timeOrigin + 220_000, lines: log };
  game.logCount = log.length;

  const summary = formatGameDiagnosticSummary(game);
  const lines = summary.split("\n");
  expect(summary.length).toBeLessThanOrEqual(8000);
  expect(summary).toContain(
    "再开局 · 进入 0 · 挂载 100 · 底板 240 · 揭开 250 · 帧回调 265 · 候选 250 · 可操作 350 pickCapital · 草选 470",
  );
  expect(summary).toContain("cityDecodeWait 130+100（2次）");
  expect(summary).toContain("cityPaint 230+5（2次）");
  expect(summary).toMatch(/开采前权威锚[^\n]*#0–2/u);
  expect(summary).toMatch(/归档省略 7/u);
  expect(summary).toMatch(/9000 音效 #20 cityHit 开始/u);
  expect(summary).toMatch(/9200 变化 锦囊入口=隐藏/u);
  expect(summary).toMatch(/9500 音效 #20 cityHit 结束（切后台）/u);
  const openingScenes = lines.filter((line) => line.startsWith("现场 "));
  expect(openingScenes[0]).toMatch(
    /3\/12[^\n]*行动座 0[^\n]*待操作[^\n]*兵粮寸断[^\n]*已连接[^\n]*锦囊入口 可用/u,
  );
  expect(openingScenes[1]).toMatch(/已连接[^\n]*锦囊入口 隐藏/u);
  const autopilotStates = lines.filter((line) => /变化 [^\n]*托管=/u.test(line));
  expect(autopilotStates.length).toBeLessThan(30);
  expect(summary).toMatch(/219000 命令 #77 用锦囊 已发送/u);
  expect(summary).toMatch(/219060 命令 #77 用锦囊 被拒绝[^\n]*本座的决策窗已关闭/u);
  expect(summary).toMatch(/219061 变化 抉择卷轴=可用/u);
  expect(summary).toContain("提交后未出现操作入口");
  expect(summary).toMatch(/9500 1800\.2 [^\n]*最重/u);
  expect(summary).toMatch(/9820 首帧 20/u);
  expect(summary).toMatch(/^0 5000 250\/0 20 20 20 0\/0 - 0 0\/0 首窗$/mu);
  expect(summary).toMatch(/^5000 9510 88\/0 17 17\.8 1800\.2 0\/0 - 0 2\/1900\.5 最慢窗$/mu);
  expect(summary).toContain("LoAF 未支持");
  const logRows = lines.filter((line) => line.includes("玩法条目"));
  expect(logRows.length).toBeGreaterThan(0);
  expect(logRows.every((line) => line.endsWith("整行结束"))).toBe(true);
  expect(logRows.at(-1)).toContain("玩法条目 74");
  expect(summary).toMatch(/对局日志[^\n]*省略 [1-9][0-9]* 条/u);
});

function summarizeTimeline(events: GameDiagnosticTimelineEvent[]): string {
  return formatGameDiagnosticSummary(
    archivedGame(
      captureOf({
        perf: null,
        timeline: {
          timeOrigin,
          startedAt: 1000,
          capturedAt: 5000,
          baseline: { at: 1000, state: scene },
          authorityAnchorBeforeStart: null,
          events,
          omitted: 0,
        },
      }),
    ),
  );
}

test.each([[false], [true]])("最近的完整操作链保留回执后的权威收包与入口变化", (lateReceipt) => {
  const events: GameDiagnosticTimelineEvent[] = [
    { kind: "command", stage: "sent", id: 70, command: "upgradeProperty", at: 2000 },
    { kind: "command", stage: "sent", id: 71, command: "useJinnang", at: 2050 },
    {
      kind: "command",
      stage: "result",
      id: 71,
      command: "useJinnang",
      outcome: "accepted",
      logOffset: 106,
      at: 2100,
    },
    { kind: "authorityLog", source: "tail", at: 2120, offset: 105, count: 1 },
    { kind: "authorityLog", source: "tail", at: 2150, offset: 106, count: 3 },
    {
      kind: "state",
      at: 2190,
      changes: {
        turn: { ...scene.turn, turnPhase: "AwaitingDecision" },
        controls: { ...scene.controls, decisionScroll: "available" },
      },
    },
    { kind: "command", stage: "sent", id: 72, command: "endDecision", at: 2300 },
    ...(lateReceipt
      ? [
          {
            kind: "command",
            stage: "result",
            id: 70,
            command: "upgradeProperty",
            outcome: "accepted",
            logOffset: 102,
            at: 2330,
          } as const,
        ]
      : []),
    {
      kind: "state",
      at: 2350,
      changes: { controls: { ...scene.controls, decisionScroll: "available", target: "city" } },
    },
    ...Array.from({ length: 20 }, (_, index) => ({
      kind: "authorityLog" as const,
      source: "tail" as const,
      at: 2400 + index * 100,
      offset: 109 + index,
      count: 1,
    })),
  ];
  const summary = summarizeTimeline(events);

  expect(summary).toContain("命令 #71 用锦囊 已发送");
  expect(summary).toContain("命令 #71 用锦囊 已受理 日志 #106");
  expect(summary).toContain("收到权威日志尾段 #106–108");
  expect(summary).toContain("1190 变化 相位=Playing/AwaitingDecision · 抉择卷轴=可用");
  expect(summary).not.toContain("收到权威日志尾段 #105–105");
  expect(summary).not.toContain("命令 #70");
  expect(summary).not.toContain("命令 #72");
  expect(summary).not.toContain("目标=城池");
});

test("精简文件按回执行号查原文、按同一时钟查卡顿，跨段只写现场变化", () => {
  const capture = captureOf({
    perf: {
      startedAt: 1000,
      stoppedAt: 10000,
      timeOrigin,
      loafSupported: false,
      windows: [],
      slowFrames: [],
      jank: [{ t: 2050, deltaMs: 85, ctx }],
    },
    timeline: {
      timeOrigin,
      startedAt: 1000,
      capturedAt: 10000,
      omitted: 0,
      baseline: { at: 1000, state: scene },
      authorityAnchorBeforeStart: null,
      events: [
        { kind: "state", at: 2000, changes: { turn: { ...scene.turn, round: 3, turnNumber: 12 } } },
        { kind: "state", at: 3600, changes: { turn: scene.turn } },
        { kind: "command", stage: "sent", id: 71, command: "useJinnang", at: 4000 },
        {
          kind: "command",
          stage: "result",
          id: 71,
          command: "useJinnang",
          outcome: "accepted",
          at: 4100,
          logOffset: 106,
        },
        { kind: "authorityLog", source: "tail", at: 4150, offset: 106, count: 3 },
        { kind: "command", stage: "sent", id: 72, command: "endDecision", at: 4200 },
        { kind: "state", at: 5000, changes: { controls: { ...scene.controls, peeking: true } } },
        { kind: "audio", stage: "start", at: 6000, sound: "cityHit", instanceId: 88 },
        { kind: "error", at: 6100, message: "声音中断" },
        ...Array.from({ length: 30 }, (_, i) => ({
          kind: "authorityLog" as const,
          source: "tail" as const,
          at: 7000 + i,
          offset: 109 + i,
          count: 1,
        })),
      ],
    },
  });
  const game = archivedGame(capture);
  const rows = Array.from({ length: 139 }, (_, i): LogEvent => ({
    ts: timeOrigin + i,
    round: i === 60 ? 3 : 2,
    turn: i === 60 ? 12 : 7,
    player: null,
    category: "system",
    brief: "公开记录" + i,
    detail: "",
  }));
  game.log = { capturedAt: capture.capturedAt, lines: rows };
  game.logCount = rows.length;
  const focus = () => formatGameDiagnosticFile(game, undefined, "focus");
  const report = focus();
  expect(report).toContain("命令 #71 用锦囊 已受理 日志 #106");
  expect(report).toContain("#106 公开记录106");
  expect(report).toContain("6000 音效 #88 cityHit 开始");
  expect(report.match(/声音中断/gu)).toHaveLength(1);
  expect(report.match(/选择都城入口/gu)).toHaveLength(1);
  expect(report).toContain("查阅中=是");
  expect(report).toContain("#60 公开记录60");
  capture.perf!.timeOrigin = timeOrigin + 1;
  expect(focus()).not.toContain("#60 公开记录60");
  expect(focus()).toContain("卡顿无法对齐");
});

test("连续收到权威日志后仍优先保留播放失败和命令拒绝", () => {
  const summary = summarizeTimeline([
    { kind: "audio", stage: "end", reason: "failed", sound: "cityHit", instanceId: 8, at: 1100 },
    {
      kind: "command",
      stage: "result",
      id: 87,
      command: "buyProperty",
      outcome: "rejected",
      reason: "该座位尚未轮到操作",
      at: 1210,
    },
    ...Array.from({ length: 13 }, (_, index) => ({
      kind: "authorityLog" as const,
      source: "tail" as const,
      at: 1220 + index * 33,
      offset: 253 + index,
      count: 1,
    })),
  ]);

  expect(summary).toContain("音效 #8 cityHit 结束（播放失败）");
  expect(summary).toContain("命令 #87 购地 被拒绝 该座位尚未轮到操作");
});

test("旧帧窗标明滚动口径和缺失能力，只称留存的最大卡顿", () => {
  const summary = formatGameDiagnosticSummary(
    archivedGame(
      captureOf({
        perf: {
          startedAt: 5_000,
          stoppedAt: 9_000,
          loafSupported: false,
          windows: [
            {
              t0: 5_100,
              frames: 91,
              p50: 16.7,
              p95: 19,
              max: 93,
              longTasks: 0,
              longTaskMs: 0,
              loafCount: 0,
              loafScriptMs: 0,
              loafStyleLayoutMs: 0,
              ctx,
            },
          ],
          jank: [{ t: 8_900, deltaMs: 93, ctx }],
          slowFrames: [],
        },
      }),
    ),
  );

  expect(summary).toContain("客户端时间线未采样");
  expect(summary).toMatch(/帧窗口径 历史滚动[^\n]*止点未记/u);
  expect(summary).toContain("首窗、最慢窗未验");
  expect(summary).toContain("重窗未记录");
  expect(summary).toContain("前台帧距合计未记录");
  expect(summary).toMatch(/长任务 能力未记录[^\n]*LoAF 未支持/u);
  expect(summary).toMatch(/^~100 \? 91\/\? 16\.7 19 93 \? - 0$/mu);
  expect(summary).toContain("3900 93 0 留存最重");
  expect(summary).toMatch(/前后台 · 未采样/u);
});

test("摘要注明整段音效统计，并在一长串近期事件之前交代已经滚出的异常", () => {
  const capture = captureOf({
    perf: null,
    timeline: {
      timeOrigin,
      startedAt: 1000,
      capturedAt: 15000,
      baseline: { at: 8000, state: scene },
      authorityAnchorBeforeStart: null,
      omitted: 1200,
      events: Array.from({ length: 512 }, (_, i) => ({
        kind: "authorityLog" as const,
        at: 8100 + i,
        source: "tail" as const,
        offset: i,
        count: 1,
      })),
      history: {
        peak: 2,
        omitted: 7,
        sounds: {
          upgrade: {
            instances: 5,
            started: 3,
            ends: { natural: 3, failed: 2 },
            clips: { "a.ogg": 3 },
            shortestGapMs: 204,
            repeated: 2,
          },
        },
        earlier: [
          {
            round: 1,
            turn: 2,
            count: 2,
            event: {
              kind: "audio",
              sound: "upgrade",
              instanceId: 7,
              at: 1050,
              stage: "end",
              reason: "failed",
              failure: { source: "media", clip: "a.ogg", code: 3, message: "首播解码中断" },
            },
            last: { round: 2, turn: 5, id: 9, at: 3110 },
          },
        ],
      },
    },
  });
  capture.errors.push({
    at: timeOrigin + 1050,
    message: "音效 #7 upgrade 结束（播放失败） a.ogg 解码失败 MediaError 3 首播解码中断",
  });
  capture.errors.push({
    at: timeOrigin + 3110,
    message: "音效 #9 upgrade 结束（播放失败） a.ogg 解码失败 MediaError 3 首播解码中断",
  });
  const summary = formatGameDiagnosticSummary(archivedGame(capture));
  expect(summary).toContain("开播 3 次，失败 2 次");
  expect(summary).toContain("第1轮第2回合，50 毫秒");
  expect(summary).toContain("共 2 次，末次在第2轮第5回合");
  expect(summary.match(/首播解码中断/gu)).toHaveLength(1);
  expect(summary).toContain("另有 7 次异常未留明细");
  expect(summary.length).toBeLessThanOrEqual(8000);

  const game = archivedGame(capture);
  const rows = Array.from({ length: 1200 }, (_, index): LogEvent => {
    const base = {
      ts: timeOrigin + index,
      round: index < 10 ? 1 : 2,
      turn: index < 10 ? 2 : index < 20 ? 5 : 7,
    };
    if (index >= 26 && index < 32)
      return {
        ...base,
        brief: "蜀 因【细水长流】获得 8 两",
        player: "蜀",
        category: "skill",
        amount: 8,
        detail: "skillFire owner=p1 skill=suifeng",
      };
    return {
      ...base,
      player: "吴",
      category: "system",
      brief: index === 4 ? "吴升级长安" : index === 15 ? "吴升级街亭" : "吴得守城收入",
      detail: "cityIncome player=p2 property=prop-test amount=1",
    };
  });
  game.log = { capturedAt: capture.capturedAt, lines: rows };
  game.logCount = rows.length;
  const full = formatGameDiagnosticFile(game);
  const focus = formatGameDiagnosticFile(game, undefined, "focus");
  expect(focus).toContain("#4 吴升级长安");
  expect(focus).toContain("#15 吴升级街亭");
  expect(focus).toContain("#0–9");
  expect(focus).toContain("#10–19");
  expect(focus).toMatch(/蜀 因【细水长流】获得 8 两[^\n]*×6[^\n]*合计\+48[^\n]*#26[^\n]*#31/u);
  expect(focus).toContain("#1184–1199 ×16 吴得守城收入");
  expect(focus.match(/首播解码中断/gu)).toHaveLength(1);
  expect(focus).toContain("另有 7 次异常未留明细");
  expect(focus).toMatch(/1200 条[^\n]*省略/u);
  expect(focus).not.toContain("cityIncome player=");
  expect(focus.length).toBeLessThan(full.length / 5);
});

test("极长现场明细和日志整项省略，仍交代待操作及连接状态", () => {
  const oversized = "超长内容".repeat(3_000);
  const capture = captureOf({
    perf: null,
    timeline: {
      timeOrigin,
      startedAt: 0,
      capturedAt: 100,
      baseline: {
        at: 0,
        state: {
          ...scene,
          decision: {
            ...scene.decision,
            choices: Array.from({ length: 80 }, () => ({ id: oversized, available: true })),
          },
          connection: { roomId: "DIAG", status: "failed", failure: oversized },
        },
      },
      authorityAnchorBeforeStart: null,
      events: [],
      omitted: 0,
    },
  });
  capture.device.ua = oversized;
  const game = archivedGame(capture);
  const row = {
    ts: timeOrigin,
    round: 2,
    turn: 7,
    player: null,
    category: "system" as const,
    detail: "",
  };
  game.log = {
    capturedAt: timeOrigin,
    lines: [
      { ...row, brief: "保留整行" },
      { ...row, brief: oversized },
    ],
  };
  game.logCount = 2;

  const summary = formatGameDiagnosticSummary(game);
  expect(summary.length).toBeLessThanOrEqual(8000);
  expect(summary).not.toContain("超长内容");
  expect(summary).toContain("待操作 选项 80 项，明细过长已省略");
  expect(summary).toContain("连接 连接失败 DIAG 过长已省略");
  expect(summary).toMatch(/对局日志 #0–0[^\n]*省略 1 条/u);
  expect(summary).toMatch(/^#0 2\/7 保留整行$/mu);
  game.log.lines.push({ ...row, brief: "最新一笔" });
  const gap = formatGameDiagnosticSummary(game);
  expect(gap).toMatch(/对局日志 #0–0、#2–2[^\n]*省略 1 条/u);
  expect(gap).not.toContain("超长内容");
});
