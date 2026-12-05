import type { GameMoment } from "@dafung/core/engine/timing";

/** 时机中文短名(被动技小注;全集 Record,编译期穷尽)。 */
export const SKILL_MOMENT_LABEL: Record<GameMoment, string> = {
  // 生命周期
  GameStart: "对局开始",
  SetupComplete: "选都完成",
  GameOver: "终局判定",
  // 回合与轮
  TurnStart: "回合开始",
  TurnEnd: "回合结束",
  RoundStart: "轮首",
  RoundEnd: "轮末",
  // 掷骰与行军
  BeforeMarch: "行军前",
  BeforeRoll: "掷骰前",
  DieRolled: "行军掷骰后",
  AfterMarch: "行军后",
  // 落格与路径
  CapitalHalt: "驻跸",
  LandedOnProperty: "落他人城",
  PassedPlayer: "途经他人",
  MarchPassedCity: "经过城池",
  // 城池
  PropertyBought: "购城后",
  PropertyUpgraded: "城升级后",
  PropertyDemolished: "城受损",
  PropertyLost: "失城后",
  // 珍宝与锦囊
  TreasureGained: "获得珍宝",
  TreasureSold: "售宝后",
  TreasureLost: "失宝后",
  TradeSettled: "交涉成交",
  JinnangGained: "得锦囊后",
  PeekApplied: "窥探生效",
  JinnangAnnounced: "锦囊宣布",
  // 玩家状态
  CashGained: "得银",
  CashLost: "失去银子",
  BeforeExhaustionRest: "休整前",
  TurnSkipImposed: "被强加跳回合",
  StaminaLoss: "损失体力",
  // 破产与终局
  PlayerBankrupt: "破产出局",
  AssetsSeized: "资产被收",
  BankruptcySettle: "破产变卖",
};
