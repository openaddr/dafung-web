# ADR-0012 对局决策的交互入口

早期将购地等行军决策放在常驻信息旁。实玩时容易错过需要抉择的停顿点，因此由卷轴集中呈现这些决策。

## 决策

- 早期的购地、城防升级、珍宝交易和轮首选技共用抉择卷轴。现行入口见[抉择操作区](../design/DESIGN.md#抉择操作区)。这些操作已移到右栏，便于对照沙盘和行军进度。换技和破产清算继续使用由 [`DecisionScrollLayer`](../../apps/client/src/app/screens/game/scroll/DecisionScrollLayer.tsx) 挂载的居中卷轴。
- 出牌阶段在右栏选择锦囊或主动技，再按各自的目标与确认流程执行。反应锦囊的手牌与操作见 [ADR-0017](./0017-non-blocking-reaction-windows.md)。
- 「你可」技能触发后使用技能选择卡。进入掷骰阶段自动行军。阶段与出牌入口见[回合与行军](../reference/rules/03-回合与行军.md)。

决策完成后的演出见 [ADR-0010](./0010-presentation-event-stream.md)。卷轴按钮符号见 `src/app/screens/shared/Sym.tsx`。
