# 退役名词志(glossary-tombstones)

退役词条与弃用名墓碑一行式收殓:名→退役票/ADR+avoid 名单;GLOSSARY 主件只留现役词(定名+卫词),票号/ADR 即考古线索。

**掷骰签（Dice Roll Sign）与手牌架骰面徽章**（[ADR-0043](../adr/0043-dice-roll-sign-presentation.md) 的旧形制已退役，行军骰点在右栏展示，拼点签面保留）。
**驱动仲裁（Drive Arbiter）**（单机改由房间驱动后退役，#404）。_Avoid_: busy 锁、调度器（已废）
**环游图**(#948,随 ADR-0048 地图系统瘦身整图退役):_Avoid_: 环游图、闭环图、环形图、默认图(已废)
**自建地图(Custom Map)**(#947,随 ADR-0048 整体退役):_Avoid_: 自建地图、自定义地图、编辑器地图(已废)
**州名(Region)**(#828,随 #823 区域单源化退役):_Avoid_: 区域→区域分组、地域(已废)
**特殊城池**（随 [ADR-0037](../adr/0037-special-city-event-field.md) 退役）：_Avoid_: 特殊城池、功能格、特殊格、白踩之地、事件格、税关、涪陵渡、新野驿站（已废）
**手势栈(.bv-stack,ADR-0045)**(#946 退役,ADR-0048):_Avoid_: 双板双写(已废)
**默认行为(Default action)**(词条现役,墓碑行移此):_Avoid_: fallback choice(已废)
**定制问询(Custom Inquiry,#424,ADR-0022)**(#1065 整线退役):_Avoid_: 定制问询、Custom Inquiry、自定义问询、自定义弹窗(已废)
**命令流重放(Command Replay)**(已随 ADR-0021 退役,术语仅存档):_Avoid_: 读叙述推理(已废)
**己城摸牌**（[#2213](https://github.com/openaddr/dafung-web/issues/2213) 退役）。经过或到达自己的城池不再发牌。见[摸牌规则](./rules/06-锦囊.md#摸牌)。
**都城补给(Resupply)**(词条现役,墓碑行移此):_Avoid_: 驻跸费、补给系数、沃野、边陲(已废)
**珍宝城与商市城**（随城池落格事件退役）：_Avoid_: 珍宝城、商市城、宝物城、宝物商店、探宝格、宝物格、商市格（已废）
**随机事件格**(随辅路机制整体移除,ADR-0023):_Avoid_: 随机事件格、锦囊事件(已废)
**中伏**(随辅路机制整体移除,ADR-0023):_Avoid_: 中伏(已废)
**降噪口(Reaction Mute,「本回合不再询问」)**(词条现役,墓碑行移此):_Avoid_: 暂定无懈、免打扰(已废)
**单人格弹层(Seat Pop,#701)**(#1097 退役,#1096 决议1):_Avoid_: 席位详情窗、个人面板、托管钮、格 tap 开详情(已废)
**巡幸得状(WarrantGained)**(已废,2026-11-01):_Avoid_: 过起点领钱、俸禄、委任状、巡幸得状(已废)
**等级珠(Level Pips)**（随 ADR-0070 由等级徽记取代）：_Avoid_: 等级珠、档位珠、等级印、城楼加层、星级（已废）
**等级徽记**（V27 由屋面色阶取代，#1906 改用立石）：_Avoid_: 等级徽记（已废）
**立石**（原台基上的等级标记，现由[城匾数字](../design/DESIGN.md#52-棋盘)显示等级）。
**城防条**（随 #1908 由城匾底色与匾下读数取代）：_Avoid_: 城防条（已废）
**回合胶囊(Turn Capsule)**（#762 引入，V27 由顶栏轮次与行动席高亮取代）：_Avoid_: 回合胶囊、回合常驻条、常驻横幅、N 轮 chip、回合横幅收编态（已废）。[表现支线退役 #1758](https://github.com/openaddr/dafung-web/issues/1758)

## 城池攻防改版（ADR-0071）

- 旧机遇、机遇必出、奇遇、机遇章、机遇笺及声望调档已退役。
- 锦囊城（旧称锦囊格）与天命城（旧称天命格）已退役，相关城池按普通城结算。
- 旧自选耗竭处置相位 `AwaitingExhaustion`、旧「体力变更」技能时机、声望变更与白得城池时机均已退役。

## 体力退役（ADR-0082）

- 体力、耗竭、外敌乘虚、休整及整回合罚跳随 [ADR-0082](../adr/0082-retire-stamina.md) 退役。对应事件是 `staminaChanged`、`exhaustionResolved` 与 `turnSkipped`，对应时机是 `StaminaLoss`、`BeforeExhaustionRest` 与 `TurnSkipImposed`。
- 技能标记与「你可」选择闸随放逐退役。`AwaitingSkillChoice` 和 `respondSkillChoice` 是旧库的问询相位和应答命令。
