# 玩家从哪里跟上行军，在哪里读懂城池结算

[棋盘与沙盘游戏如何让玩家跟住移动，看懂一座城发生了什么？](https://github.com/openaddr/dafung-web/issues/1928) · [群雄逐鹿 · 安卓动效设计地图｜看清每次行动，记住关键战局](https://github.com/openaddr/dafung-web/issues/1926) · 2026-12-12 · [本作核对版本 508c7114](https://github.com/openaddr/dafung-web/tree/508c7114fa0bf6b59811985eef1c5a832707b0cc)

**先试让玩家能从中途看懂。** 视线从手牌架回到沙盘时，应能凭最后一段驿道找到行动棋子，凭驿道末端的标记分清暂驻和到达。看见一座城变色，应能分清谁出手、谁接城、谁收银。最值得检验的是后三者分属不同席位时，视线能否留在这座城。

## 一手案例

以下是开发者说明和特定版本源码能确认的行为。没有实测原作的显示时长、操作延迟或长期观看效果。每段末尾是对本作的判断。

### 数字棋盘

- **《Ticket to Ride》把出手者和地图上的多个位置连起来。** [BGA 游戏页署名 thoun](https://en.boardgamearena.com/gamepanel?game=tickettoride)。开启占线确认时，界面标出两端城市、显示半透明车厢，确认或取消都撤掉预览。[确认分支](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/src/ts/states/ChooseAction.ts#L268-L275) · [撤预览](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/src/ts/states/ChooseAction.ts#L324-L354) · [两端与车厢](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/src/ts/map.ts#L824-L851) · [透明度](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/src/scss/map.scss#L418-L426)。收到占线通知，更新该席余车数，车厢从这席的计数器飞向各自轨位，按轨位序号错开发出。[通知](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/src/ts/Game.ts#L1018-L1039) · [起点和终点](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/src/ts/map.ts#L534-L549) · [分批落车](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/src/ts/map.ts#L675-L719)。**可借**同一批位置先整体预览，再逐处确认结果。多节车厢各占一格，本作单枚棋子离开后，途中城市不该留下棋子分身。原作的[地图选项](https://github.com/thoun/tickettoride/blob/94d44213695f77aad64fb863badc43497268039c/gamepreferences.json#L125-L136)已提示全图在手机上可能过小。固定全图时可借端点，避免在每格增加图标。
- **Lichess 的 Chessground 让上一手和下一手共存。** 普通走子记录起止格。开关启用时，上一手、被将军格、当前选中格和候选落点各有自己的标记。组件判断能否走子时查行棋方与合法落点，成功走子会清掉当前动画。[记录与换手](https://github.com/lichess-org/chessground/blob/b4f605018e1043640c917e82a74b214cb58e4a05/src/board.ts#L125-L181) · [格子标记](https://github.com/lichess-org/chessground/blob/b4f605018e1043640c917e82a74b214cb58e4a05/src/render.ts#L227-L241) · [允许走子](https://github.com/lichess-org/chessground/blob/b4f605018e1043640c917e82a74b214cb58e4a05/src/board.ts#L249-L261)。这是组件行为，未证明整个平台的联网时序。**可借**把刚才走过的两端留给晚看一眼的人，新一手的操作照常接入。同城多棋还需要国号与棋子位置配对。
- **《Monopoly》把掷骰和操纵棋子分开。** 育碧的 Maxime Ritter 说明，玩家可简化掷骰输入，也可手动移动棋子、让它自动走或跳过这段操作。[官方访谈中关于互动元素的问答](https://news.ubisoft.com/en-us/article/6KBIQNPgqtAQWeyvX7UTPI/monopoly-accessibility-spotlight)。**可借**让结果脱离完整移动过程仍可读。本作已自动行军，玩家无须多点一次确认或手动跟镜头。

### 策略沙盘

- **《韦诺之战》分开画出范围、路线和停下的原因。** 可达格着色，范围外压暗，当前路线画足迹，关键格另有控制区和占领标记。[格面渲染](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/game_display.cpp#L463-L524) · [逐格标记](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/game_display.cpp#L607-L655)。移动中可滚动取景，逐格等待上一步动画。遭遇隐藏敌人时，实际行程受限，揭示伏击者，按可见性给出提示。[移动与取景](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/units/udisplay.cpp#L337-L376) · [实际止步](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/actions/move.cpp#L1066-L1139) · [可见条件](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/actions/move.cpp#L1000-L1022) · [提示](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/actions/move.cpp#L1262-L1278)。**可借**让例外在止步处有明确原因。固定全图保留周边参照，舍去自动滚屏和逐格阻塞。拦检尚未结束时只呈现公开的暂驻，不能提前亮出别人的牌。
- **同作把地点归属和收益分开读。** 当前行动方用本方色旗标识。村庄按占有方和可见性取旗，关闭地图动画仍取首帧。界面另报占有村庄数和扣除维护费后的每回合净收入。[行动方](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/reports.cpp#L1794-L1805) · [村庄旗](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/display.cpp#L268-L329) · [村数与净收入](https://github.com/wesnoth/wesnoth/blob/655f24724386ad0215e557e786b9cd248dbe2e53/src/reports.cpp#L1555-L1615)。**可借**让地格一直回答“归谁”，席位回答“谁得了多少”。本作有多席分银，且燕尾旗已专指都城，归属仍看屋面。
- **《云顶之弈》有直接的失败记录。** 团队曾放慢部分技能、补足行进过程、突出关键角色，仍遇到烟幕影响对象难辨、快速位移难跟、远距离效果命中前消失。[Riot 开发复盘「Combat Clarity」](https://teamfighttactics.leagueoflegends.com/en-gb/news/dev/dev-teamfight-tactics-galaxies-learnings/)。**可借**专测最远两端，线消失时目标端应已有可读反馈。范围内铺满火光也可能看漏个别城市。

[BGA 设计指南 A.2–A.4、D.3、F.2](https://en.doc.boardgamearena.com/images/5/57/Guidelines_UX_new_compressed.pdf#page=16)建议明确当前可做的事、合并重复更新、恢复时重建待办状态。由此推测，反复观看仍有用的是位置、例外和实得，重复的逐笔飞行更适合合并。是否成立要看玩家多轮后的表现。

## 对照本作的代码证据

1. [行军每段走完才亮该段驿道](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/useMarch.ts#L223-L246)。[暂驻](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/event-extract.ts#L787-L810)、[拦停与都城必停](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/event-extract.ts#L501-L545)可分辨。要核对的是临时停住与最终落定在盘面上的差别。
2. 火烧连营公布的[城主和受击城分开记录](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/packages/core/src/engine/jinnang-execution.ts#L334-L349)。[指示线落在城主棋子](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/event-extract.ts#L714-L733)，[暖橙台基标出受击城](../design/DESIGN.md#45-锦囊牌面)。逐城结算中，`fireWallImpact` 至多报一次最重的结果，遇到非都城攻陷时还会先报，再处理其余城池。[结算顺序](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/packages/core/src/engine/jinnang-execution.ts#L810-L861)。因此逐城表现应取[实扣护盾、防御值](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/packages/core/src/engine/game-events.ts#L163-L179)及[当次归属和收支](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/city-settlement.ts#L272-L386)，不能用一次重音推断整批结束。
3. 往席位飞的铜钱从[收款玩家所在格](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/event-extract.ts#L95-L105)起飞，见[金额取位](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/event-extract.ts#L154-L169)、[合并进账](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/orchestrator.ts#L176-L199)与[席位终点](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/fx/FxLayer.tsx#L474-L491)。远程攻城时，指示线和铜钱都可能离受击城很远。这是待验证的误读原因。

## 两组安卓对照假设

沿用[玄墨鎏金、横屏固定全图和现有触区](../design/DESIGN.md#47-移动端形态)，拿[现有顶栏、右栏及城池图稿](../design/DESIGN.md#51-对局屏优先)作对照。下列样例分别使用[关中图](../../packages/core/maps/guanzhong.json)的前几座城，不带额外加成。

**一、保留布局，试验最后一段驿道能否解释止步。** 三枚棋子同在长安，魏掷四。顶栏魏印与魏棋的国号同步突出，只让魏棋沿驿道行军。魏离开己城晋阳时只提示实际摸牌张数，暂驻吴的幽州时末段亮到城边，在城基外留一道有缺口的细环。吴不出，魏续行至己都辽东，细环在辽东闭合，城旗与右栏的驻跸读数对上。吴打出半路杀出，则亮出吴的牌，幽州城基细环闭合，直接结算。两条分支都不画到襄平。到达后留下最后一段。下一次行军、进入目标段或手动定位席位时撤去旧痕，避免与可选目标混淆。[行军规则](../reference/rules/03-回合与行军.md#己城摸牌) · [拦检与亮牌](../adr/0075-reaction-selection-and-presentation.md)

**二、重排亮牌和收支，试验能否把结果留在城上。** 魏以长安为火源打出[火烧连营](../reference/rules/06-锦囊.md#锦囊目录)，三城均归吴，吴棋在远处。草选只给魏看，公布后受击三城一起标出。试把原牌与识破链移到沙盘边沿靠近出牌席的位置，保留右栏应答。若链终作废，撤去范围，保留原有城况。若原计生效，三城保持可见，按结算顺序依次突出变化。城匾就地标出实扣，席位格并行显示有正负号的实收实付。同一次城池结算给同席的多笔进账可合并显示，轮末守城收益另算。代价是顶栏更挤，尤其要查八席下金额和亮牌会不会挡住国号与城名。[拆招](../reference/rules/06-锦囊.md#拆招细则) · [伤害、燃烧与分银](../reference/rules/04-地产经济.md#防御值与城池伤害)

| 吴的三座城                                                                   | 生效后应能读出什么                                                               |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 长安，未燃烧，防御值 20、护盾 6                                              | 护盾余 3，防御值仍为 20，起火。魏从此城获得的即时奖励为 0。                      |
| 晋阳，1 级非都城，无盾，防御值 3。此击后蜀仍在有资格接城的玩家中累计伤害最高 | 魏打出最后一击，蜀接城。突出屋面换色和一级满防，魏领攻陷奖励，分池另看各席实收。 |
| 幽州，吴都，1 级，无盾，防御值 3                                             | 防御值归零，保留吴的屋面和旗。吴失去当时现金的一半，向下取整。                   |

**操作与恢复。** 两组都按[本席操作条件](https://github.com/openaddr/dafung-web/blob/508c7114fa0bf6b59811985eef1c5a832707b0cc/apps/client/src/app/controllers/controller.ts#L375-L408)开放，受询席有权应答便能操作，普通落格抉择只等本席行军落定，均不等余下演出。减少动态效果时直接显示末段、缺口环或闭合环、逐城实扣及席位差额。新抉择优先，追帧缩短过渡，吸附或重连时撤过期痕迹，按摘要恢复当前城况、有效响应窗与剩余时间。沿用[提取即定格、单写者、落后即校准](../adr/0029-presentation-self-consistency-invariants.md)和[原截止时刻](../adr/0017-non-blocking-reaction-windows.md)。

**待 APK 验证。** 六席先看 844×390，八席复核 667×375，再查 932×430。人类与电脑、单机与联机共用同一演出。右栏停在资源页，静音，先完整看，再从手牌架移开视线只看后半段。用同一局面分别对照现状与对应改动，首次及重复数轮后分别记录能否指出谁走、哪城暂驻、为何停、三城各变了什么、谁接城和谁得银。再在应答中切后台返回。若把暂驻误判为到达、把魏误认作新城主、漏看都城失银，或为看清演出错过应答，记下具体遮挡与误判发生在哪一拍。尚未做原型或真机验收。
