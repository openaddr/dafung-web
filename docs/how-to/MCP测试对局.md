# 用 MCP 运行测试对局

## 启动与入座

只运行测试房时，可以在全新工作区执行 `bun install --frozen-lockfile --filter @dafung/mcp`。参与开发和运行仓库测试时用完整的 `bun install`。

运行 `bun run mcp:player:http`。让每个 Agent 的 MCP 客户端都使用 Streamable HTTP，连接 `http://127.0.0.1:4380/mcp`。可用 `bun run mcp:player:http --port 0` 让系统分配端口，客户端填启动时打印的地址。房间由这个测试进程持有。[默认端口 `PORT`](../../scripts/mcp/http.ts)

原有标准输入输出方式可用 `bun run mcp:player`。在 MCP 客户端中，命令填 `bun`，参数填该工作区 `scripts/mcp/stdio.ts` 的绝对路径。同一进程里的工具调用共用测试房间。

房主调用 `create_room` 并分享房间码。其他玩家用房间码调用 `join_room`，各自保存返回的 `roomId`、`seat`、`seatToken`。这些字段平铺在座位工具输入中。负责推进测试时钟的协调者保存建房返回的 `clockToken`。

## Agent 的抉择循环

调用 `wait_for_decision` 等本席抉择。等待由服务端续读本席事件，其他席可以继续提交。默认最长等待 25 秒，`timeoutMs: 0` 会即时检查。[等待时限 `MAX_MCP_SEAT_WAIT_MS`](../../scripts/mcp/seat-wait.ts)

- `decision` 带当前候选、阶段、已选步骤和应答期限。取回复中的 `decision.decisionPoint` 作为 `act_as_seat` 的 `observedPoint`。本席在别人的回合也可能收到响应窗询问。
- 在[选择技能的轮次](../reference/rules/08-玩家技能.md#选择技能)开始时，待选席位各用自己的决策点发 `selectRoundSkill` 草选 `skillId`，再发 `confirm`。先确认的席位可在本席视图看到等待状态，其他席位仍可用原决策点应答。「随机应变」用 `selectSkillSwapCandidate` 选择新技能、`selectSkillToReplace` 选择旧技能，再发 `confirm`。发 `keepSkills` 可保留原技能。
- `notice` 交付本席可见的相关事件，例如窥牌或珍宝交割。本席抉择失效或等待期间托管权限变化时，`permissions` 交付当前权限。`permissions.decisionPoint` 为 `null` 时丢弃旧抉择，`permissions.autopilot` 为 `{ on, decisionPoint }` 时可提交托管切换，为 `null` 时本席无此权限。
- `eventGap: true` 表示游标过期后已重新锚定，旧事件存在缺口。`gameOver` 交付胜者和判胜原因。到时返回 `waiting`，程序可继续等待。
- 测试房时钟由持凭证的协调者推进。座位的等待请求可以取消。
- TypeScript 客户端可以用 `McpSeatClient` 保存凭证、续读游标和已取得的原提交。`waitForDecision(timeoutMs, signal)` 接受本次等待的时限与 `AbortSignal`，取消后可以用同一客户端继续等待。`reconnect()` 恢复原席摘要，`retrySubmission(id)` 重发已经取得的原提交。工具结果是一份文本，业务结果可用 `readMcpToolResult` 解析。[座位客户端](../../scripts/mcp-seat-client.ts)

## 应答与拦检

`wait_for_decision` 返回的 `decision.decision.kind` 为 `respondReaction` 时，按[当前选项](../../scripts/mcp/seat-decision.ts)用 `act_as_seat` 操作。每次草选后可再读同一决策点，截止时刻 `deadlineAt` 不变。前 3 步读取 `decision.decision` 中的字段。

1. 看 `playable` 和 `selectedHandIndex`。新询问只有一种锦囊可用时，第一张已选中。用 `selectCard` 传原牌位 `handIndex`，选另一张同名牌可换牌并保留选城。再选同一张或发 `cancel` 会同时撤销牌和城。
2. 拦检时，`window.tileIndex` 是暂驻城。`marchTargets` 按行军顺序列出可选城格，`selectedMarchTarget` 是当前选择。选牌后单城默认选中，多城用 `toggleTarget` 传城格号 `id`，再选同城可撤销。仅当 `canClearMarchTarget` 为真时，发 `back` 可只撤销手动选的城。
3. `canConfirm` 为真时发 `confirm` 提交。发 `pass` 只放弃本次，`muteReactions` 放弃本次及当前行动者本回合余下的应答。
4. 确认选城后，若还在等其他城主答复，用 `observe_seat` 查 `view.snapshot.marchTargetTileIndex`。只有本人看得到选定城格，行军结束后恢复为 `null`。实际扣牌见[行军拦检](../reference/rules/03-回合与行军.md#途经他人城池拦检半路杀出281)。

## 从开局到终局

1. 房主调用 `create_room`，传入 `{"seats":2,"seed":25058,"target":3100}`。第二席入座后，房主用自己的凭证调用 `pick_map`，传入 `mapId: "guanzhong"`，再调用 `start_game`。可用地图编号由 `list_maps` 提供。
2. 每席用 `wait_for_decision` 查看本席选项。轮到选都时，用 `act_as_seat` 发 `selectCapital`，传入第一个可用候选的 `tileIndex`，再发 `{"type":"confirm"}`。客席 `p1`（陇）先选长沙（19），房主 `p0`（楚）再选辽东（5）。两席各付 1,500 两，余 3,500 两。
3. 第 1 回合，客席的锦囊依次是「横征暴敛」「投石」「投石」「临阵磨枪」。客席发 `{"type":"selectCard","handIndex":0}`，再发 `{"type":"confirm"}`。房主付 20 两，客席收 20 两。剩下两张「投石」和一张「临阵磨枪」都可用，客席发 `{"type":"pass"}` 结束出牌。
4. 协调者用房间码与时钟凭证执行 `advance_room_clock`，传入 `ms: 1000`，触发自动起摇和行军。[自动起摇时长 `AUTO_ROLL_DELAY_MS`](../../packages/core/src/engine/timings.ts)
5. 客席从长沙走五步到凉州（0），发 `{"type":"chooseLand","command":"buyProperty"}`，付 2,300 两，余 1,220 两。第 1 回合结束时两席均可查到终局，房主 `p0` 以 3,480 两获胜，判胜原因为 `TargetNetWorth`。[双席实测](../../test/online/mcp-player.test.ts)

## 观察、回执与恢复

- `observe_seat` 返回当前局面摘要、本席抉择、可用候选、已选步骤、期限以及本席可见的事件。省略游标时，返回最近一页，最多 32 条事件。每席保存返回的 `eventCursor`，下次观察用该游标读取之后的事件。若 `hasMoreEvents` 为真，继续分页。重放某页时，把该页的 `eventFromCursor` 和 `eventCursor` 分别作为 `eventCursor` 和 `untilEventCursor` 传入。每席连接的游标回读窗口为最近 256 条事件。收到 `eventCursorExpired` 时，省略游标重新请求摘要和游标。[事件上限 `EVENT_PAGE_SIZE` 和 `RETAINED_EVENT_COUNT`](../../scripts/mcp/test-room.ts)
- `read_board` 查询完整沙盘，也可传 `tileIndices` 查询指定城格。`read_seat_details` 可传 `targetSeat` 读取指定座位的公开资料，本席手牌随本席查询交付。SDK 的 `readMap()` 缓存固定地图数据，城主与城况由 `readBoard()` 按需读取。[按需查询入口](../../scripts/mcp/player-tools.ts)
- `read_log` 按公开行号读取对局日志，包括命令行 `cmd` 和终局行 `final`。例如传入 `{"offset":0,"limit":25,"format":"brief"}` 和座位凭证。`brief` 返回简报，`structured` 带机读字段。每页默认 32 行，最多 100 行。用 `nextOffset` 续页。回执的 `logOffset` 使用相同的零起始行号。SDK 的 `readReceiptLog(id)` 默认从回执处读 8 行简报。[对局日志](../reference/对局日志.md) · [日志分页 `DEFAULT_LOG_PAGE_SIZE` 和 `MAX_LOG_PAGE_SIZE`](../../scripts/mcp/player-tools.ts) · [按回执读日志 `RECEIPT_LOG_LIMIT`](../../scripts/mcp-seat-client.ts)
- `act_as_seat` 可附本席当前的 `observedPoint`。草选返回 `draft`，当前不可操作返回 `unavailable` 和原因。发出提交时返回 `submission` 和 `receipt`。用 `submit_as_seat` 重发原提交可查回原回执。拒绝原因见 `reasonCode` 和 `reason`。
- HTTP 客户端发送 MCP 会话终止请求（`DELETE`）后，该会话建房、入座或重连时建立且仍有效的席位连接会断开。其他席位可以继续对局，另一会话已重连的席位保持在线。也可调用 `disconnect_seat` 断开单席。用原凭证调用 `reconnect_seat` 后，省略游标观察本席，从当前摘要重新续读。房主可调用 `dismiss_room` 解散测试房。

## 复跑验收

快速验证运行 `bun test test/online/mcp-player.test.ts test/online/mcp-player-http.test.ts test/online/mcp-seat-agent-http.test.ts`。

[清偿与破产](../../test/online/bankruptcy-submission.test.ts)从相同的欠款局面出发，分别确认出售资产和宣告破产，核对决策权限、双方通知、回执与交割。[现金账本](../../test/log-cash-ledger.test.ts)核对清偿、破产和零现金等路径的收支。定向运行 `bun test test/online/bankruptcy-submission.test.ts test/log-cash-ledger.test.ts`。

[四席长局](../../test/online/mcp-player-long-http.test.ts)使用关中图，建房参数为 `{"seats":4,"seed":2366,"target":10000}`。赵、吴、宋、滇各用一个 HTTP 客户端依次入座。赵、宋、滇先开启托管，首个选择都城的吴最后开启。

1. 第 21 回合，滇收回托管。赵行军时，滇在「半路杀出」响应窗内终止 HTTP 会话并原座重连。核对决策点和截止时刻，选择不出，重新开启托管。
2. 对局自然结束后比对四席的胜者、终局回合与资产。从局头起分页读取全部结构化日志，按每笔收支回算各席现金，与终局余额核对。

```bash
DAFUNG_SLOW=1 bun scripts/bun-release.ts --files test/online/mcp-player-long-http.test.ts
```

### 长局负载样本

以下负载和游标样本采自 28 城关中图，使用种子 11 和采样时的规则。优化前后均跑至第 137 回合，四席终局现金一致。排除对局标识和时间戳后，2,036 行日志逐行一致。按 MCP 工具名与入参、单份回复文本计数。旧流程的续读行使用同场实测的游标回复。本次流程由程序推进时钟并增量观察，模型负载样本计入响应窗、清偿与终局停留时的 9 次等待和 5 次操作。测试由脚本决定操作，实际模型负载随行动次数及查阅范围变化。token 使用 `o200k_base`，16 个工具定义单独约占 3,034 token。

| 口径                   | 调用数 | 请求 token | 回复 token | 总 token |
| ---------------------- | -----: | ---------: | ---------: | -------: |
| 旧流程全部调用，无游标 |    814 |     36,223 |    775,675 |  811,898 |
| 旧流程全部调用，有游标 |    814 |     48,674 |    417,475 |  466,149 |
| 本次全部调用           |    829 |     51,443 |    429,074 |  480,517 |
| 本次模型负载样本       |     14 |        823 |      2,567 |    3,390 |

整张识破规则合入前，同一种子在第 64 回合清偿 2,400 两，第 138 回合交获胜。该固定基线的全部调用从 808,538 token 降至 503,251 token，其中选给模型的样本为 3,018 token。

### 观察游标的历史样本

引入游标前的静止观察内嵌对局日志。引入游标后，在每个时点先省略游标调用 `observe_seat`，再用刚返回的游标观察。两次快照和日志行数一致。字节按单份 MCP `content[0].text` 的 UTF-8 编码统计，token 使用 `o200k_base`。表中为单次样本，各次运行生成的 ID 会使 token 数略有变化。

| 观察时点        | 样本             | 事件数 | UTF-8 字节 |   token |
| --------------- | ---------------- | -----: | ---------: | ------: |
| 第 131 回合出牌 | 原实现静止观察   |      0 |    399,917 | 125,152 |
| 第 131 回合出牌 | 新实现默认观察   |     32 |      5,824 |   1,922 |
| 第 131 回合出牌 | 新实现已追平游标 |      0 |      1,959 |     673 |
| 第 138 回合终局 | 原实现静止观察   |      0 |    437,097 | 136,683 |
| 第 138 回合终局 | 新实现默认观察   |     32 |      5,372 |   1,726 |
| 第 138 回合终局 | 新实现已追平游标 |      0 |      1,983 |     669 |

[局内玩家交互协议](../adr/0076-player-interaction-protocol.md) · [stdio 实测](../../test/online/mcp-player.test.ts) · [独立 HTTP 会话实测](../../test/online/mcp-player-http.test.ts)
