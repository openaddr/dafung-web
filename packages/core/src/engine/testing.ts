// 测试场景工具:仅 test/ 可 import,生产代码(src/app、scripts)不得引用。
// 负责相位摆位与落格组合;引擎步骤直接调用 GameEngine 公共方法。
import type { GameEngine, TurnPhase } from "./authority";
import type { PendingLandKind } from "./movement-flow";

class TestEngine {
  /** 被包引擎(公开只读引用,测试沿用原有断言习惯)。 */
  readonly engine: GameEngine;

  constructor(engine: GameEngine) {
    this.engine = engine;
  }

  // ──────────────────────────── 相位摆位 ────────────────────────────

  /** 直写回合相位(测试前置态;生产路径由引擎状态机推进)。 */
  forceTurnPhase(phase: TurnPhase): void {
    this.engine.turnPhase = phase;
  }

  /** 把座位 seat 的棋子直摆到主路 tile(测试前置态;生产路径由 rollAndMove 推进)。 */
  place(seat: number, tile: number): void {
    this.engine.players[seat].position = tile;
  }

  /** 把当前活跃玩家直摆到主路 tile(place 的活跃位速记)。 */
  placeActive(tile: number): void {
    this.engine.activePlayer.position = tile;
  }

  /** 决策摆位:置待决策落格载荷(pendingLand)并进 AwaitingDecision——等价于引擎
   *  resolveLanding 落在无主可购/己城可扩格后的相位态。C2 后决策消费读 pendingLand,
   *  不再直写 lastLandOutcome(表现态)。 */
  armDecision(kind: PendingLandKind, propertyId: string): void {
    this.engine.pendingLand = { kind, propertyId };
    this.engine.turnPhase = "AwaitingDecision";
  }

  // ──────────────────────────── 场景组合 ────────────────────────────

  /** 落格前置对:置 Land 相位并结算落格。 */
  land(): void {
    this.engine.turnPhase = "Land";
    this.engine.resolveLanding();
  }

  /** 摆位 + 落格一步到位(测试最高频组合:摆活跃玩家到 tile 并结算落格)。 */
  landActiveAt(tile: number): void {
    this.placeActive(tile);
    this.land();
  }

  /** 对局日志扁平文本。 */
  logText(): string {
    return this.engine.log.map((l) => `${l.brief} ${l.detail}`).join("\n");
  }
}

/** 测试场景工厂:组合引擎前置态与落格步骤(test/ 专用)。 */
export function testEngine(engine: GameEngine): TestEngine {
  return new TestEngine(engine);
}
