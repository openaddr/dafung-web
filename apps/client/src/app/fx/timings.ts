// 客户端演出编排与界面时长,集中调参。
// CSS 动效取自 packages/core/src/engine/theme.ts 的 Motion，由 gen:theme 生成 tokens.css。
// 与 --dur-* 同值的字段直接引用 Motion;其余编排窗口保留独立调参。
// 下方时长表按取数时的倍率求值,分两条缩放通道:
//   演出编排(MARCH/FX/DUEL/CEREMONY)经 scStage:先做 sc 缩放,再除追帧速度倍率;
//   静态结果、界面和节拍只吃 sc(e2e 键)，不随追帧压缩。
// 追帧积压越深播得越快(ADR-0029);倍率变化即时作用于播放期取数。
// 无倍率键且无追帧时逐位恒等,不落地板。
import { Motion } from "@dafung/core/engine/theme";
import { motionPreference } from "@app/hooks/use-media-query";

/** 调试时间倍率:按需辅助在模块加载前写入 localStorage;未注入时 S===1,
 *  sc 直通(不落地板——80ms 级短拍必须保持原值)。 */
const E2E_TIME_SCALE_KEY = "dafung-e2e-time-scale";
/** 调试桥门禁键:installDebugHooks 仅在 dev 构建或 localStorage 预置本键时
 *  注册 __dafung。按需辅助在页面初始化前注入;正式构建未注入时不挂载调试桥。 */
export const E2E_DEBUG_BRIDGE_KEY = "dafung-e2e-debug-bridge";
/** e2e 反应窗时长覆盖(单机,毫秒):联机的同款配置经 server env E2E_REACTION_MS
 *  注入 registry(#284);单机进程内房间(LocalController)经本键走同一 registry
 *  选项。按需辅助在页面加载前写入本键;未注入时不覆盖,走 core
 *  REACTION_WINDOW_MS 常量表——配置缺席不是兜底,与 server.ts 同模式。 */
const E2E_REACTION_MS_KEY = "dafung-e2e-reaction-ms";
/** 读反应窗覆盖(0 = 不覆盖):无 localStorage 环境(bun 单测跑 app 模块)按未注入。 */
export const e2eReactionWindowMs = (): number => {
  if (typeof localStorage === "undefined") return 0;
  return Number(localStorage.getItem(E2E_REACTION_MS_KEY) ?? "") || 0;
};
/** e2e bot 步进配速覆盖(单机,毫秒;#730):联机的同款配置经 server env
 *  E2E_BOT_STEP_MS 注入 registry;单机进程内房间(LocalController)经本键走同一
 *  registry 选项 botStepMs。null = 键缺席(生产/真人局/bun 单测),生产装配层走
 *  core BOT_STEP_MS;显式 "0" = 关配速(e2e 提速通道)。 */
const E2E_BOT_STEP_MS_KEY = "dafung-e2e-bot-step-ms";
/** 读 bot 步进配速覆盖(null = 未注入):键值非法(负数/非数)按未注入。 */
export const e2eBotStepMs = (): number | null => {
  if (typeof localStorage === "undefined") return null;
  const raw = localStorage.getItem(E2E_BOT_STEP_MS_KEY);
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
/** 仅调试时间倍率应用此观察下限;生产恒等直通,追帧除法不再落地板。 */
export const TIME_SCALE_FLOOR_MS = 100;

const S = (() => {
  if (typeof localStorage === "undefined") return 1;
  const raw = Number(localStorage.getItem(E2E_TIME_SCALE_KEY) ?? "");
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
})();

// ── 追帧运行时速度倍率(#610,ADR-0029 不变量③轻档)──
// 生产由 SnapshotEffects 出队点判档驱动(积压越深倍率越高,LAG.scaleMin~scaleMax,
// 回落到线即回 1);e2e/单测从不驱动(判据主尺 = 到达序游标差,机器时间,天然不误触发)。
// 域 = 速度倍率(#570 决议正典:「积压越深播得越快,1.5~3x 全演出压缩」),消费在
// scStage 的除法里(时长 = 基准 ÷ 倍率)。评审实锤(#608-#611 复审 F1):旧实现把
// 倍率乘进时长,积压越深播得越慢,方向与决议相反——本域注释即钉死教训。与 e2e 键的
// 合成在 scStage:两通道语义正交(整局时间轴缩放 vs 应急速播),除法天然同向可组合。
let catchupScale = 1;

/** 行军帧诊与本次路程定时取同一追帧倍率。 */
export const getCatchupScale = (): number => catchupScale;

/** 设置追帧运行时速度倍率(唯一生产调用口 = SnapshotEffects 判档路径):非法值当场炸
 *  (零兜底)——倍率是确定事实,静默夹取会掩盖判档 bug;<1 = 减速,与「追帧」相反,同炸。 */
export const setCatchupScale = (scale: number): void => {
  if (!(Number.isFinite(scale) && scale >= 1))
    throw new Error(`setCatchupScale:非法追帧速度倍率 ${scale}`);
  catchupScale = scale;
};

/** 界面/节拍时长缩放(模块内约定俗成的 sc):只吃 e2e 键,追帧倍率不进门——
 *  UI TTL、bot 节拍(core/timings)都不是棋盘演出。
 *  无键时直通(不落地板,80ms 级短拍保持原值)。 */
export const sc = (ms: number): number => {
  if (S === 1) return ms;
  return Math.max(Math.round(ms * S), TIME_SCALE_FLOOR_MS);
};

/** 演出编排时长缩放(行军/特效/拼点/仪式的唯一取数口):e2e 通道(sc)之上
 *  再除追帧速度倍率——1.5~3x 速播 = 时长压到 1/1.5~1/3,倍率变化即时作用于播放期
 *  取数。除法不再落地板:地板(TIME_SCALE_FLOOR_MS)是 e2e 缩短方向的观察性下限,
 *  追帧若也吃地板,80ms 短拍在 1.5x 档反从 80 涨到 100,压缩方向被地板二次倒转。 */
export const scStage = (ms: number): number => {
  const base = sc(ms);
  return catchupScale === 1 ? base : Math.round(base / catchupScale);
};

/** 开局翻签只影响签面，选都触区随座位决策点开放。 */
export const CAPITAL_DRAW = {
  flipMs: sc(Motion.dur.slow),
  stepMs: sc(205),
  holdMs: sc(550),
} as const;

/** 投石、冲车从前摇借时间给器物。近处仍在 300ms 命中，跨区仍在 600ms 命中。 */
export const siegeWeapon = (id: string | null | undefined) => id === "投石" || id === "冲车";
export const fireTravelMs = (duration: number) => Math.round(duration * 0.4);
const takeoverMs = 680;
export const CITY_STRIKE = {
  get responseMs() {
    return scStage(220);
  },
  source: (nearby: boolean, id?: string | null) =>
    scStage(siegeWeapon(id) ? (nearby ? 30 : 100) : nearby ? 60 : 120),
  card: (nearby: boolean, id?: string | null) =>
    scStage(siegeWeapon(id) ? (nearby ? 50 : 180) : nearby ? 100 : 200),
  line: (nearby: boolean, id?: string | null) =>
    scStage(siegeWeapon(id) ? (nearby ? 220 : 320) : nearby ? 140 : 280),
  get barMs() {
    return scStage(185);
  },
  get embersMs() {
    return scStage(160);
  },
  /** 沿驿道过火与各城余焰同拍展开，不占用下一步操作。 */
  get fireSweepMs() {
    return scStage(Motion.dur.reveal);
  },
  improve: (cardId: string | null) =>
    scStage(cardId === "增援" ? Motion.dur.fast : Motion.dur.slow),
  /** 城旁实扣与席位拆桥判词从揭晓起静留，下一次出牌、应答和归账无需等待读完。 */
  readoutMs: sc(1050),
  get feedbackMs() {
    return scStage(Motion.dur.fx);
  },
  get breachMs() {
    return scStage(220);
  },
  // 单城攻陷从旧防见底到新归属定格约 1200ms，之后才发奖。
  get vacateMs() {
    return scStage(300);
  },
  get takeoverMs() {
    return scStage(takeoverMs);
  },
  /** 续选已提前揭晓实收，落币仍为断栓和展旗留出三倍追帧下的最短易主间隔。 */
  get conquestCoinMs() {
    return Math.round(sc(takeoverMs) / LAG.scaleMax);
  },
  // 都城先见底，再保旗揭晓实扣。有收款席时连同飞钱共约 1600ms。
  get retainedMs() {
    return scStage(930);
  },
  get levelMs() {
    return scStage(180);
  },
};

/** 座位目标的原牌入叠到落线，总时长与沙盘指向动画一致。 */
export const cardImpactMs = (nearby: boolean) =>
  CITY_STRIKE.source(nearby) + CITY_STRIKE.card(nearby) + CITY_STRIKE.line(nearby);

/** 锦囊生效时的器物动作，跟随演出倍率，不另设读牌等待。 */
export const cardMotionMs = () => scStage(Motion.dur.slow);

/** 公开牌面的席位飞入、读牌停留和退场，共用演出时钟。 */
export const PUBLIC_CARDS = {
  get enterMs() {
    return scStage(Motion.dur.med);
  },
  /** 合并批的下一张牌或签面切入前，留一拍读完已落定的牌面。 */
  get readMs() {
    return scStage(Motion.dur.med);
  },
  get holdMs() {
    return scStage(Motion.dur.fx);
  },
  get exitMs() {
    return scStage(Motion.dur.med);
  },
};

/** 落后即校准判据阈值(#610,ADR-0029 ③;#570 决议:混合尺+分类非布尔;#730/ADR-0061
 *  再定标:阈值必须高于「配速后正常局」的水位,吸附回归异常治理本位,不为常规积压买单)。
 *  定标依据(#730 台架实测:bot 已按 BOT_STEP_MS 配速,健康水位 = 在播 1-2 批的回合内
 *  尾流;最长常规演出块 = 都城停链/破产仪式 ≈6s):
 *  - gapBatches=5:差 5 批 ≈ 一个完整 bot 回合的演出未开播(配速下 3-4 命令/回合),
 *    追帧介入;1-4 批 = 正常尾流与瞬时抖动,平滑吸收(colyseus peak 档);
 *  - ageMs=20s:配速下队列头等待 ≈2-3 批 × 播放时长 ≈6-10s,20s ≈ 2× 余量;兜住主尺
 *    盲区(单批超长、游标差恒小,#600);吃 sc(只随 e2e 键,判据时距不进追帧通道
 *    ——阈值追倍率会抵消负反馈),烤定值不随运行时倍率漂移;
 *  - consecutiveForSnap=6:3× 顶速连播 6 块(≈10s+)仍追不上 = 产出结构性快于播放上限
 *    (掉线追平/全 bot 观战级),才升吸附(colyseus ema 持续分量同构);
 *  - scaleMin/scaleMax=1.5~3(决议口径,速度域:scStage 时长除以倍率)、
 *    scaleStep=0.5/批:gap=5 起步 1.5×,每深一批 +0.5×,gap≥8 顶格 3×。
 *    批数/倍率无量纲,不吃 sc。 */
export const LAG = {
  gapBatches: 5,
  ageMs: sc(20000),
  consecutiveForSnap: 6,
  scaleMin: 1.5,
  scaleMax: 3,
  scaleStep: 0.5,
} as const;

/** 行军各段按距离匀速计算，时长限制在 minSegMs 与 maxSegMs 之间。 */
export const MARCH = {
  get closeMs() {
    return scStage(180);
  },
  get flagMs() {
    return scStage(Motion.dur.slow);
  },
  get minSegMs() {
    return scStage(80);
  },
  get maxSegMs() {
    return scStage(460);
  },
  /** 常速行军遇长停时一帧最多推进的毫秒数。短路还受半格时长约束。 */
  get maxFrameMs() {
    return scStage(100);
  },
  /** 匀速段的每秒像素数。 */
  speed: 720,
} as const;

/** 瞬时特效的编排时长。组件把缩放后的时长传给 CSS 动画，
 *  清理计时从同一个动画时长加上余量得出。 */
export const FX = {
  /** 摸牌飞入和旁观席张数放大共用这一拍。 */
  get handDrawMs() {
    return scStage(Motion.dur.med);
  },
  /** 本席纸声与最近一次普通落币或净化水声的目标间隔，不占手牌操作时间。 */
  get drawAfterCoinMs() {
    return scStage(175);
  },
  /** 右栏的行军落点停留时间。 */
  get marchArrivalMs() {
    return scStage(3200);
  },
  /** 珍宝亮牌和签面落定后留住读数，不占用后续动作的时间。 */
  get treasureExplorationMs() {
    return scStage(1000);
  },
  /** 朱砂/漆金印落章弧钤定段(#849 棒3):fx.css fx-seal-slam 时长经本值由 FxLayer
   *  消费点内联注入(keyframe 只管形不时刻度,随 e2e/追帧通道缩放)。 */
  get sealSlamMs() {
    return scStage(Motion.dur.fast);
  },
  /** 建都时筑印与升旗同拍完成。 */
  get capitalRaiseMs() {
    return scStage(450);
  },
  /** 朱砂/漆金印钤定停持+消隐全长(#849 棒3):fx.css fx-svg-seal-linger 时长,
   *  内联注入同 sealSlamMs;linger 全长 ≤ sealMs 清理窗(choreography-invariants 钉)。 */
  get sealLingerMs() {
    return scStage(850);
  },
  get sealMs() {
    return scStage(900);
  }, // 印章清理窗(原与 fx.css 0.85s 字面量硬同步,#849 棒3 起动画全长走
  // sealLingerMs 内联,本值退居单侧清理窗,余量 50ms 不再两头同步)
  get roadFlowMs() {
    return scStage(700);
  }, // 驿道流光高亮存留
  /** 易主流光清理窗(架构体检 B 批):动画全长走 fx.css --dur-fx/2 token,本值只作
   *  store TTL(sealMs 同口径,余量对齐 roadFlowMs)。 */
  get ownFlashMs() {
    return scStage(700);
  },
  /** 火焰填满时，短暂停在消耗前的标记数。 */
  get burningPulseMs() {
    return scStage(Motion.dur.med);
  },
  /** 出牌指示线全程存活(#281 P2-E):生长 200ms → 停 200ms → 淡出 300ms(FreeKill
   *  IndicatorLine 同参数),三段编排进 fx.css 三条同长 keyframes 的百分比刻度
   *  (fx-jline-life/grow/feather-in,棒2 拆条)。#849 棒3 起本值是全长唯一事实源:
   *  FxLayer 消费点把同一 getter 内联注入三条 keyframes 的 animationDuration——
   *  清理窗与动画全长同源单值,追帧压缩天然同步,无两头同步账。 */
  get jinnangLineMs() {
    return scStage(700);
  },
  /** 金圈一拍动画全长(技能施展定音,#849 棒3):fx.css fx-pulse-ring 时长经本值由
   *  FxLayer 消费点内联注入(keyframe 只管形不时刻度)。 */
  get pulseRingMs() {
    return scStage(650);
  },
  /** 金圈清理窗(landPulseMs,#828 翻面为技能施展定音清理窗):pulseRingMs 全长 + 清理余量,单侧窗口不再与
   *  fx.css 字面量两头同步(#849 棒3 同 sealMs 口径)。 */
  get landPulseMs() {
    return scStage(750);
  },
  /** 破产墨渍晕开动画全长(#885):fx.css fx-inkblot-bloom 时长经本值由 FxLayer
   *  消费点内联注入(keyframe 只管形不时刻度,随 e2e/追帧通道缩放)。 */
  get inkBloomMs() {
    return scStage(1000);
  },
  /** 破产墨渍清理窗(S7,#885 同 landPulse 口径):inkBloomMs 全长 + 清理余量,
   *  单侧窗口不再与 fx.css 字面量两头同步。 */
  get inkBlotMs() {
    return scStage(1100);
  },
  /** 破产撒币清理窗(S7,#885 起单侧窗口):coinRainMs 全长 + 清理余量。余量
   *  基准 1400→1450:撒币错拍三步(3×45=135)此前未入账,原 1400 在 1x 就差
   *  35ms 掐掉最迟一枚的尾段——入通道时补齐既有缺口,编排语义不变。 */
  get coinBurstMs() {
    return scStage(1450);
  },
  /** 铜钱雨/撒币动画全长，撒币清理窗 coinBurstMs 另含三步错拍。 */
  get coinRainMs() {
    return scStage(Motion.dur.fx);
  },
  /** 撒币错拍步长(#885):Coin 撒币档 animationDelay 按 (c%4) 步进错拍,随通道
   *  缩放(同 #849 棒3 口径:delay 也入通道,窗账才全同向);最迟一拍
   *  3×本值 + coinRainMs ≤ coinBurstMs(choreography-invariants 钉)。 */
  get coinStaggerMs() {
    return scStage(45);
  },
  /** 金钱飞行归账全程(#764):进账铜钱贝塞尔弧飞至席位格(450ms 档)。演出编排族,
   *  吃 scStage;时长经内联注入 CSS 动画(DuelSignsOverlay 同法:keyframe 只管形
   *  不时刻度),抵达拍 animationend 即摘——本值是飞行时长的唯一事实源。 */
  get cashFlyMs() {
    return scStage(450);
  },
  /** 席位余额亮起一拍，时长与 CSS 的 --dur-fast 一致，追帧时也留足这一拍。 */
  cashGlowMs: Motion.dur.fast,
} as const;

/** 沙盘上的拼点演出。DuelSignsOverlay 和编排器共用这组时长。 */
export const DUEL = {
  /** 幕启时为参与本轮拼点的各席留出签位。 */
  get curtainMs() {
    return scStage(200);
  },
  /** 起摇前向内推签，位移随签数调整。 */
  get windupMs() {
    return scStage(80);
  },
  /** 各席同时起摇，签面轮换虚影。 */
  get shakeMs() {
    return scStage(600);
  },
  /** 重掷沿用幕面，起摇减半。浅积压先省掉重复起摇，保留实际点数。 */
  get rerollShakeMs() {
    return catchupScale > 1 ? 0 : this.shakeMs / 2;
  },
  /** 各席依序落签的间隔。 */
  get clackGapMs() {
    return scStage(150);
  },
  /** 签面落定动画须在 verdictMs 判词时间内结束。 */
  get landMs() {
    return scStage(260);
  },
  /** 签面·末签落定→判词拍:金圈/沉暗/金「平」钤落(判词磬同拍) */
  get verdictMs() {
    return scStage(520);
  },
  /** 判词停留时间，留给玩家辨认加点与平局。 */
  get holdMs() {
    return scStage(900);
  },
  /** 签面·整幕渐出;与 --dur-med 同源(经 Motion),fx.css .duel-overlay-out 消费同一 token */
  get fadeOutMs() {
    return scStage(Motion.dur.med);
  },
  /** 大胜签面强调取最高点与次高点的差。 */
  blowoutMargin: 3,
  /** 大胜峰值·金圈二次冲击波全长(#849 棒1,P1-B3):胜方金环 scale 1→1.55 涨散。
   *  DuelSignsOverlay 经 --duel-wave-ms 内联注入 fx.css(keyframe 只管形不时刻度)。 */
  get blowoutWaveMs() {
    return scStage(500);
  },
  /** 大胜峰值·冲击波延迟(#849 棒1「延迟约两拍」):拍长取拼点节拍 clackGapMs,
   *  两拍 ≈ 300ms——等 #769 胜方点数弹跳读完再炸。经 --duel-wave-delay 注入。 */
  get blowoutWaveDelayMs() {
    return scStage(300);
  },
} as const;

/** 破产局部演出相对倒旗起拍的时间。退出时取消未到的晕墨、撒币和交棒等待。 */
export const CEREMONY = {
  get fallMs() {
    return scStage(1100);
  },
  get blotAtMs() {
    return scStage(1000);
  }, // 铭牌墨渍晕开起始拍
  get coinsAtMs() {
    return scStage(1500);
  }, // 铜钱撒落拍(coinsBox 音同拍)
  get settleMs() {
    return scStage(2600);
  }, // 仪式收口(撒币看完再交还编排链)
  coinCount: 10, // 撒币枚数(8–12 档中值,#492 决议)
} as const;

/** 演出只观察中断和解除监听，单个 AbortSignal 也可以直接传入。 */
export interface PlaybackSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", cancel: () => void): void;
  removeEventListener(type: "abort", cancel: () => void): void;
}

/** 队列、回合和单笔回执都能中断当前等待。只在实际等待时订阅，结束时一起解除，
 * 不让整局存活的队列信号持有每个已播事件，也不要求 WebView 实现 AbortSignal.any。 */
export function playbackSignal(...sources: PlaybackSignal[]): PlaybackSignal {
  return {
    get aborted() {
      return sources.some((source) => source.aborted);
    },
    addEventListener(type, cancel) {
      for (const source of sources) source.addEventListener(type, cancel);
    },
    removeEventListener(type, cancel) {
      for (const source of sources) source.removeEventListener(type, cancel);
    },
  };
}

/** 只等演出。首触交还或取消会话时，同拍释放队列，不等下一格或下一帧。 */
export function waitForPlayback(
  schedule: (finish: () => void) => () => void,
  signal?: PlaybackSignal,
  motion?: EventTarget | null,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      signal?.removeEventListener("abort", cancel);
      motion?.removeEventListener("change", cancel);
      resolve();
    };
    const cancel = () => {
      stop();
      finish();
    };
    const stop = schedule(finish);
    signal?.addEventListener("abort", cancel);
    motion?.addEventListener("change", cancel);
  });
}

/** 读牌、城况、归账与行军的停顿。已在减动时直接显示，途中开启也撤销原计时。 */
export function holdReadout(ms: number, signal?: PlaybackSignal): Promise<void> | void {
  if (ms <= 0 || signal?.aborted) return;
  const motion = motionPreference();
  if (motion?.matches) return;
  return waitForPlayback(
    (finish) => {
      const timer = setTimeout(finish, ms);
      return () => clearTimeout(timer);
    },
    signal,
    motion,
  );
}

/** 界面反馈时长只随调试倍率 sc 缩放，独立于棋盘演出的追帧速度。 */
export const UI = {
  /** 交棒时独立计时，决策、摸牌和行军不等待提示消退。 */
  turnOpeningMs: sc(Motion.dur.reveal + Motion.dur.slow),
  /** 沙盘交易在揭晓后留给玩家核对，附带收款等最后一笔到账再计时。 */
  tradeResultMs: sc(1500),
  tradeRefusedMs: sc(1000),
  /** F4 三屏统一提示 TTL(gameStore.pushHint / netStore.pushHint 单一口径)。 */
  get hintTtlMs() {
    return sc(1800);
  },
  /** 大厅国号复制成功反馈的自动熄灭(L-7:ref 计时防重复点击提前熄灭)。 */
  get copyFeedbackMs() {
    return sc(1000);
  },
  /** 席位现金 count-up(#764):滚动补间时长两档——小额(差额 < 大额阈值)500ms、
   *  大额 900ms;rAF 补间消费(seat-cash.ts),阈值常量在同文件(金额语义不属时间表)。 */
  get cashCountSmallMs() {
    return sc(500);
  },
  get cashCountLargeMs() {
    return sc(900);
  },
} as const;

/** 等一帧(requestAnimationFrame 两拍:先让 React commit,再拿稳定 DOM)。 */
export const nextFrame = (signal?: AbortSignal): Promise<void> =>
  waitForPlayback((finish) => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(finish);
    });
    return () => cancelAnimationFrame(frame);
  }, signal);
