# dafung-web — 群雄逐鹿(三国大富翁)

TypeScript + Bun + React 三国大富翁：公共逻辑在 `packages/core/`，联机服务器在 `apps/server/`，安卓和鸿蒙共用的客户端在 `apps/client/`。支持单机人机对战与 WebSocket 联机。玩家端交付 Tauri 安卓 APK 与鸿蒙 APP，按[移动端形态](./docs/design/DESIGN.md#47-移动端形态)验收。网页只作开发及明确请求的单次排查。**不考虑前后兼容，需要重构直接改。**

**产品只面向移动端**：只设计、实现和验证安卓与鸿蒙触屏所需功能。PC 专属快捷键、鼠标交互、布局和兼容问题不保留、不新增、不投入排查。移动端软键盘、系统返回、无障碍与不同尺寸的屏幕仍须支持。电脑上的构建、服务端和开发工具照常保留。

本文件只留红线与条件路由；配方、数值查声明单源，新增内容遵循 [ADR-0033](./docs/adr/0033-agents-content-tiering.md)。**任何改动先开工作区。**

## 版本协作(jj;硬纪律:先开工作区,再改任何东西)

配方单源：[开发与测试](./docs/how-to/开发与测试.md)「版本协作」。

1. **任何写盘先建 jj workspace**，落盘用 workspace 绝对路径，每命令固定 cwd。主树 @ 只读停靠；有别人的活即让出，唯一写入例外为 pr-merge 尾步前移空 @。
2. **交付实行后审核**。`master` 只经 PR+squash。交付人通过本地验证后推送书签、开 PR 并直接合入，维护者随后审核。workspace 谁建谁清。
3. **文件集两拍**：落盘后与 push 前各跑 `jj diff --stat`；混入先拆。收口必带 `pr-merge.ts --expect <路径>` 精确对账。
4. **收账**由 pr-merge 尾步完成；手动恢复按开发指南的触发条件执行。
5. **每个写盘里程碑跑 `jj st` 快照**，未快照内容不可恢复。

## 事实源地图

- 游戏规则与数值见[规则手册](./docs/reference/rules/README.md)。
- 领域词汇(定名与弃用名):[GLOSSARY.md](./GLOSSARY.md)
- 代码文件职责速查:[代码地图](./docs/reference/代码地图.md)
- 探索领域或变更决策前：[领域文档](./docs/agents/domain.md)、[docs/adr/](./docs/adr/)
- 视觉/交互设计(改 UI 前必读):[DESIGN.md](./docs/design/DESIGN.md)
- 接入平台能力、改棋盘渲染或引入动效库前，查[客户端与宿主的边界](./docs/explanation/移动端.md#客户端与宿主的边界)。
- 新增或更换音效前查[选材与制作](./docs/design/音效设计.md#选材与制作)。
- 文档落点与同步见[文档规约](./docs/how-to/文档规约.md)。
- 联机架构:[联机架构](./docs/explanation/联机架构.md)
- [移动端宿主边界](./docs/explanation/移动端.md#客户端与宿主的边界)与[鸿蒙构建](./apps/client/harmony/README.md)。两端共享页面、玩法与协议，只隔离原生能力和工具链。
- [发版](./docs/how-to/开发与测试.md#发版)时两端并行构建，与服务端同版、同一 GitHub Release 交付。[AppTest](./apps/client/harmony/README.md#通过-api-分发内部测试) 的 `check`、`plan` 只读，`publish` 需要另行授权。
- 部署:[部署服务器](./docs/how-to/部署服务器.md)
- 对局日志:[对局日志](./docs/reference/对局日志.md)
- 联机框架工作前查:[参考仓索引](./docs/reference/参考仓索引.md)

## 零兜底原则(全项目贯穿)

**缺失与错误直接暴露，禁止静默兜底/容错。**

- 可配置项直接读取配置，缺失或错误时报告。
- 禁 `catch {}` 吞错;`??`/`?.` 链式兜底同审——数据缺失是 bug,不是回退借口。
- 禁「理论上到不了」式防御分支;真到了就是求解逻辑有 bug,崩出来。
- 例外:①显式向用户报错的 catch(UI setError/pushHint);②纯 UI 空态展示(如「暂无可用地图」)——正常业务态。

## 统一原则

**能一套就不做两套**:玩家可见的演出、节奏与机制,对人类/bot、单机/联机一律同一套参数与形制;只有语义不同(如拼点≠行军)才允许形制不同,禁止按玩家身份或运行模式分参数档。

## 架构红线(所有代码改动必须遵守)

1. **公共包零宿主依赖**：`packages/core/src/` 只用两端可运行的接口。客户端与服务端通过公共包的导出入口共享逻辑。
2. **GameEngine player-agnostic**:引擎只知道 `activeIndex`,不关心屏幕前是谁;不写 `if (player.isLocal)`。
3. **所有状态变更走引擎公共方法**,不直接改属性——服务器可审计/序列化每次操作。
4. **LocalController 是单机专用层**;联机走 `online.ts`;两者共享 `controller.ts` 基类。controller 不加引擎假设:引擎要做新事,先加引擎方法,controller 只调用。
5. **序列化友好**:需同步的状态无函数、无循环引用、无 DOM 引用;对局按席交付，日常推进只用引擎事件批，摘要用于首连、重连与校准。见[同步模型](./docs/explanation/联机架构.md#5-同步模型)。
6. **交互类 UI 组件必须收口 shadcn/Base UI**(取无头行为层、套水墨皮,不手搓交互语义);shadcn 变量经 `app.css` 桥接 `--color-*` token,**配色单源仍是 `packages/core/src/engine/theme.ts`**。组件约定与豁免见 [组件收口](./docs/design/组件收口.md)。
7. **状态表达原则**(DESIGN §4.6):能用 UI 状态变化(边框/色彩/位移/光圈)标识的,不加文字标牌。
8. **模块治理(常设)**:源文件单一主题、文件名必须是具体领域词——笼统聚合桶(game/utils/helpers/types 式)禁止,词汇表 `_Avoid` 词不上文件名;引擎壳 `authority.ts` 行数与内容禁区由 `scripts/check-core-purity.ts` 断言强制;拆分配方见 [ADR-0019](./docs/adr/0019-module-governance-principle.md)。

## 完成定义(DoD)

改动玩家可见机制或公开契约时，在同一 PR 更新[对应说明](./docs/how-to/文档规约.md#信息放在哪)。玩法更新回填[规则手册](./docs/reference/rules/README.md)，新术语登记在[术语表](./GLOSSARY.md)。文档入口与受影响的引用一起核对。

## 关键文件

按[代码地图](./docs/reference/代码地图.md)定位数据声明和协议入口。改配色或动效参数按[设计参数配方](./docs/how-to/开发与测试.md#更新设计参数)执行。测试和单次辅助使用各屏 `testids.ts`。

## 开发陷阱速查(守门类;口径与数值一律查 [rules](./docs/reference/rules/README.md))

- 选都即迁城:**起点=各人自己的都城**,tile 0 仅选都期临时落位,勿当共同起点;`offeredCapitals` 随 rngState 序列化,联机/恢复一致。
- `AwaitingCapitalHalt` 相位已删勿复活:都城路过必停、结束回合,无「驻跸/继续」抉择。

## 验证纪律

命令、领域追加门与精确回执收口见[开发与测试](./docs/how-to/开发与测试.md)；取舍见 [ADR-0065](./docs/adr/0065-test-economics-browser-retirement.md)。

- **日常定向、收口一次**:迭代只跑受影响的无浏览器测试;完成代码后执行一次完整默认池和构建。完整整局、故障与 CLI 慢例只在对应能力改动时定向运行,不自动按批次或发版跑全慢池。
- **常驻浏览器回归已退役**:不新增、不恢复;开发、PR、集成、发版均不跑。仅用户明确要求页面观察、截图对比或浏览器复现时执行单次辅助,不形成用例、不接入门槛。实现页面、改样式、修 bug 不自动授权浏览器操作。
- **移动端真机验收**：视觉、真实手势、系统返回、软键盘、后台恢复与原生保存由用户检查，网页截图不替代。
- **测试宁缺毋滥**:新增先答守住什么、运行成本;普通展示、文案、样式与重复数值不补例。接线也属于无浏览器测试,仅守关键命令和状态通路。删除不要求等价迁移。
- **概率性不可靠例零容忍**:发现即删、默认删,不养台账;仅一两行确定性修复能根除且覆盖独有时保留。删例无需批准。
- **回归例**:每修一个真实 bug 配 1–3 个不修必挂的直接回归,先红再绿;体量与修动成比例,禁镜像实现。基建真火证据可在 PR 说明。
- **场景构造**:无浏览器测试与单次辅助均复用 `packages/core/src/engine/planter.ts` 具名种植件;字段构造不复活 force,引擎公共命令直接调用。
- **开工前 freshness**:每轮续作先 `bun run check:freshness`,过期先重定基。
- **PR 本地门槛**：按[本地验证](./docs/how-to/开发与测试.md#按生产变更选择本地验证)收口。共享类型变更先 typecheck 盘点消费点。
- **杀进程先验名**:tasklist 验名,只杀本次拉起的进程;用户 VPN `aurora_slim` 永不清理。

## Agent 工作流

- 操作工单前读[工单约定](./docs/agents/issue-tracker.md)；分诊时查[默认标签](./docs/agents/triage-labels.md)。
- 派子代理前读[派单模板](./docs/agents/派单模板.md)，落实文件属主、验证范围与主线诊断/QC。
- **执行规格票必显式调用 `implement-spec`**，每波重新加载；并行 workspace、固定起基与主线收口按派单模板。
