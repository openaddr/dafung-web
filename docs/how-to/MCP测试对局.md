# 用 MCP 运行测试对局

## 启动与入座

在装好依赖的工作区运行 `bun run mcp:player:http`。让每个 Agent 的 MCP 客户端都使用 Streamable HTTP，连接 `http://127.0.0.1:4380/mcp`。可用 `bun run mcp:player:http --port 0` 让系统分配端口，客户端填启动时打印的地址。房间由这个测试进程持有。[默认端口 `PORT`](../../scripts/mcp-player-http.ts)

原有标准输入输出方式可用 `bun run mcp:player`。在 MCP 客户端中，命令填 `bun`，参数填该工作区 `scripts/mcp-player.ts` 的绝对路径。同一进程里的工具调用共用测试房间。

房主调用 `create_room` 并分享房间码。其他玩家用房间码调用 `join_room`，各自保存返回的 `roomId`、`seat`、`seatToken`。这些字段平铺在座位工具输入中。负责推进测试时钟的协调者保存建房返回的 `clockToken`。

## Agent 的抉择循环

调用 `wait_for_decision` 等本席抉择。等待由服务端续读本席事件，其他席可以继续提交。默认最长等待 25 秒，`timeoutMs: 0` 会即时检查。[等待时限 `MAX_MCP_SEAT_WAIT_MS`](../../scripts/mcp-seat-wait.ts)

- `decision` 带当前候选、阶段、已选步骤和应答期限。取回复中的 `decision.decisionPoint` 作为 `act_as_seat` 的 `observedPoint`。本席在别人的回合也可能收到响应窗询问。
- 轮首时，每席用自己的决策点发 `selectRoundSkill` 草选 `skillId`，再发 `confirm`。先确认的席位可在本席视图看到等待状态，其他席位仍可用原决策点应答。「随机应变」用 `selectSkillSwapCandidate` 选择新技、`selectSkillToReplace` 选择旧技，再发 `confirm`；发 `keepSkills` 可保留原技能。
- `notice` 交付本席可见的相关事件，例如窥牌或珍宝交割。本席抉择失效或等待期间托管权限变化时，`permissions` 交付当前权限。`permissions.decisionPoint` 为 `null` 时丢弃旧抉择，`permissions.autopilot` 为 `{ on, decisionPoint }` 时可提交托管切换，为 `null` 时本席无此权限。
- `eventGap: true` 表示游标过期后已重新锚定，旧事件存在缺口。`gameOver` 交付胜者和判胜原因。到时返回 `waiting`，程序可继续等待。
- 测试房时钟由持凭证的协调者推进。座位的等待请求可以取消。
- TypeScript 客户端可以用 `McpSeatClient` 保存凭证、续读游标和已取得的原提交。`waitForDecision(timeoutMs, signal)` 接受本次等待的时限与 `AbortSignal`，取消后可以用同一客户端继续等待。`reconnect()` 恢复原席摘要，`retrySubmission(id)` 重发已经取得的原提交。工具结果是一份文本，业务结果可用 `readMcpToolResult` 解析。[座位客户端](../../scripts/mcp-seat-client.ts)

## 从开局到终局

1. 房主调用 `create_room`，传入 `{"seats":2,"seed":22,"target":3900}`。第二席入座后，房主用自己的凭证调用 `pick_map`，传入 `mapId: "guanzhong"`，再调用 `start_game`。可用地图编号由 `list_maps` 提供。
2. 每席用 `wait_for_decision` 查看本席选项。轮到选都时，用 `act_as_seat` 发 `selectCapital`，传入第一个可用候选的 `tileIndex`，再发 `{"type":"confirm"}`。
3. 首个出牌席从本席选项找「横征暴敛」的 `handIndex`，依次发 `selectCard`、`confirm` 和 `pass`。协调者用房间码与时钟凭证执行 `advance_room_clock`，传入 `ms: 1000`，触发自动起摇和行军。[自动起摇时长 `AUTO_ROLL_DELAY_MS`](../../packages/core/src/engine/timings.ts)
4. 行动席在赤壁发 `{"type":"chooseLand","command":"buyProperty"}`。两席查询后可看到终局。胜者为 `p0`，现金 3,900 两，判胜原因为 `TargetNetWorth`。

## 观察、回执与恢复

- `observe_seat` 返回当前局面摘要、本席抉择、可用候选、已选步骤、期限以及本席可见的事件。省略游标时，返回最近一页，最多 32 条事件。每席保存返回的 `eventCursor`，下次观察用该游标读取之后的事件。若 `hasMoreEvents` 为真，继续分页。重放某页时，把该页的 `eventFromCursor` 和 `eventCursor` 分别作为 `eventCursor` 和 `untilEventCursor` 传入。每席连接的游标回读窗口为最近 256 条事件。收到 `eventCursorExpired` 时，省略游标重新请求摘要和游标。[事件上限 `EVENT_PAGE_SIZE` 和 `RETAINED_EVENT_COUNT`](../../scripts/mcp-test-room.ts)
- `read_board` 查询完整沙盘，也可传 `tileIndices` 查询指定城格。`read_seat_details` 可传 `targetSeat` 读取指定座位的公开资料，本席手牌随本席查询交付。SDK 的 `readMap()` 缓存固定地图数据，城主与城况由 `readBoard()` 按需读取。[按需查询入口](../../scripts/mcp-player-tools.ts)
- `read_log` 按公开行号读取对局日志，包括命令行 `cmd` 和终局行 `final`。例如传入 `{"offset":0,"limit":25,"format":"brief"}` 和座位凭证。`brief` 返回简报，`structured` 带机读字段。每页默认 32 行，最多 100 行。用 `nextOffset` 续页。回执的 `logOffset` 使用相同的零起始行号。SDK 的 `readReceiptLog(id)` 默认从回执处读 8 行简报。[对局日志](../reference/对局日志.md) · [日志分页 `DEFAULT_LOG_PAGE_SIZE` 和 `MAX_LOG_PAGE_SIZE`](../../scripts/mcp-player-tools.ts) · [按回执读日志 `RECEIPT_LOG_LIMIT`](../../scripts/mcp-seat-client.ts)
- `act_as_seat` 可附本席当前的 `observedPoint`。草选返回 `draft`，当前不可操作返回 `unavailable` 和原因。发出提交时返回 `submission` 和 `receipt`。用 `submit_as_seat` 重发原提交可查回原回执。拒绝原因见 `reasonCode` 和 `reason`。
- HTTP 客户端发送 MCP 会话终止请求（`DELETE`）后，该会话建房、入座或重连时建立且仍有效的席位连接会断开。其他席位可以继续对局，另一会话已重连的席位保持在线。也可调用 `disconnect_seat` 断开单席。用原凭证调用 `reconnect_seat` 后，省略游标观察本席，从当前摘要重新续读。房主可调用 `dismiss_room` 解散测试房。

## 复跑验收

快速验证运行 `bun test test/online/mcp-player.test.ts test/online/mcp-player-http.test.ts test/online/mcp-seat-agent-http.test.ts`。关中长局与逐席现金对账使用以下定向慢测。

```bash
DAFUNG_SLOW=1 bun scripts/bun-release.ts --files \
  test/online/mcp-player-long-http.test.ts test/online/mcp-player-ledger.test.ts
```

关中种子 11 的长局由四个独立 HTTP 客户端入座。第 14 回合在响应窗内终止 HTTP 会话并原座重连，第 133 回合变卖豆袋和临淄，第 137 回合四席看到交获胜。其余未停留核验的回合由托管推进。按回执行号核对秦向交清偿 3,000 两，再读终局日志。现金账本用同一局势分别验证变卖清偿和认破产。[四席长局](../../test/online/mcp-player-long-http.test.ts) · [现金账本](../../test/online/mcp-player-ledger.test.ts)

### 长局负载样本

现行规则下，优化前后的同一种子均跑至第 137 回合，四席终局现金一致。排除对局标识和时间戳后，2,036 行日志逐行一致。按 MCP 工具名与入参、单份回复文本计数。旧流程的续读行使用同场实测的游标回复。本次流程由程序推进时钟并增量观察，模型负载样本计入响应窗、清偿与终局停留时的 9 次等待和 5 次操作。测试由脚本决定操作，实际模型负载随行动次数及查阅范围变化。token 使用 `o200k_base`，16 个工具定义单独约占 3,034 token。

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
