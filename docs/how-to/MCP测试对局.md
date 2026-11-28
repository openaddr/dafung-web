# 用 MCP 运行测试对局

## 启动与入座

在装好依赖的工作区运行 `bun run mcp:player:http`。让每个 Agent 的 MCP 客户端都使用 Streamable HTTP，连接 `http://127.0.0.1:4380/mcp`。可用 `bun run mcp:player:http --port 0` 让系统分配端口，客户端填启动时打印的地址。房间由这个测试进程持有。[默认端口 `PORT`](../../scripts/mcp-player-http.ts)

原有标准输入输出方式可用 `bun run mcp:player`。在 MCP 客户端中，命令填 `bun`，参数填该工作区 `scripts/mcp-player.ts` 的绝对路径。同一进程里的工具调用共用测试房间。

房主调用 `create_room` 并分享房间码。其他玩家用房间码调用 `join_room`，各自保存返回的 `roomId`、`seat`、`seatToken`。这些字段平铺在座位工具输入中。负责推进测试时钟的协调者保存建房返回的 `clockToken`。

## 从开局到终局

1. 房主调用 `create_room`，传入 `{"seats":2,"seed":22,"target":3900}`。第二席入座后，房主用自己的凭证调用 `pick_map`，传入 `mapId: "guanzhong"`，再调用 `start_game`。可用地图编号由 `list_maps` 提供。
2. 每席用 `observe_seat` 查看本席选项。轮到选都时，用 `act_as_seat` 发 `selectCapital`，传入第一个可用候选的 `tileIndex`，再发 `{"type":"confirm"}`。
3. 首个出牌席从本席选项找「横征暴敛」的 `handIndex`，依次发 `selectCard`、`confirm` 和 `pass`。协调者用房间码与时钟凭证执行 `advance_room_clock`，传入 `ms: 1000`，触发自动起摇和行军。[自动起摇时长 `AUTO_ROLL_DELAY_MS`](../../packages/core/src/engine/timings.ts)
4. 行动席在赤壁发 `{"type":"chooseLand","command":"buyProperty"}`。两席查询后可看到终局。胜者为 `p0`，现金 3,900 两，判胜原因为 `TargetNetWorth`。

## 观察、回执与恢复

- `observe_seat` 返回当前局面摘要、本席抉择、可用候选、已选步骤、期限以及本席可见的事件。省略游标时，返回最近一页，最多 32 条事件。每席保存返回的 `eventCursor`，下次观察用该游标读取之后的事件。若 `hasMoreEvents` 为真，继续分页。重放某页时，把该页的 `eventFromCursor` 和 `eventCursor` 分别作为 `eventCursor` 和 `untilEventCursor` 传入。每席连接的游标回读窗口为最近 256 条事件。收到 `eventCursorExpired` 时，省略游标重新请求摘要和游标。[事件上限 `EVENT_PAGE_SIZE` 和 `RETAINED_EVENT_COUNT`](../../scripts/mcp-test-room.ts)
- `read_board` 查询完整沙盘与城池。`read_seat_details` 查询诸侯公开详情和本席手牌。
- `read_log` 按公开行号读取对局日志，包括命令行 `cmd` 和终局行 `final`。例如传入 `{"offset":0,"limit":25,"format":"brief"}` 和座位凭证。`brief` 返回简报，`structured` 带机读字段。每页默认 32 行，最多 100 行。用 `nextOffset` 续页。回执的 `logOffset` 使用相同的零起始行号。[对局日志](../reference/对局日志.md) · [分页默认值 `DEFAULT_LOG_PAGE_SIZE` 和上限 `MAX_LOG_PAGE_SIZE`](../../scripts/mcp-player-tools.ts)
- `act_as_seat` 可附本席当前的 `observedPoint`。草选返回 `draft`，当前不可操作返回 `unavailable` 和原因。发出提交时返回 `submission` 和 `receipt`。用 `submit_as_seat` 重发原提交可查回原回执。拒绝原因见 `reasonCode` 和 `reason`。
- HTTP 客户端发送 MCP 会话终止请求（`DELETE`）后，该会话建房、入座或重连时建立且仍有效的席位连接会断开。其他席位可以继续对局，另一会话已重连的席位保持在线。也可调用 `disconnect_seat` 断开单席。用原凭证调用 `reconnect_seat` 后，省略游标观察本席，从当前摘要重新续读。房主可调用 `dismiss_room` 解散测试房。

## 复跑验收

快速验证运行 `bun test test/online/mcp-player.test.ts test/online/mcp-player-http.test.ts`。关中长局与逐席现金对账使用以下定向慢测。

```bash
DAFUNG_SLOW=1 bun scripts/bun-release.ts --files \
  test/online/mcp-player-long-http.test.ts test/online/mcp-player-ledger.test.ts
```

关中种子 11 的长局由四个独立 HTTP 客户端入座。第 14 回合在反应窗内终止 HTTP 会话并原座重连，第 64 回合测试变卖清偿，第 138 回合四席看到交获胜。其余未停留核验的回合由托管推进。按回执行号读取 8 行清偿日志，核对秦支出 2,400 两和巴实收 2,400 两。终局读取末尾 4 行。

原实现的静止观察内嵌对局日志。新实现在每个时点先省略游标调用 `observe_seat`，再用刚返回的游标观察。两次快照和日志行数一致。字节按单份 MCP `content[0].text` 的 UTF-8 编码统计，token 使用 `o200k_base`。表中为单次样本，各次运行生成的 ID 会使 token 数略有变化。

| 观察时点        | 样本             | 事件数 | UTF-8 字节 |   token |
| --------------- | ---------------- | -----: | ---------: | ------: |
| 第 131 回合出牌 | 原实现静止观察   |      0 |    399,917 | 125,152 |
| 第 131 回合出牌 | 新实现默认观察   |     32 |      5,824 |   1,922 |
| 第 131 回合出牌 | 新实现已追平游标 |      0 |      1,959 |     673 |
| 第 138 回合终局 | 原实现静止观察   |      0 |    437,097 | 136,683 |
| 第 138 回合终局 | 新实现默认观察   |     32 |      5,372 |   1,726 |
| 第 138 回合终局 | 新实现已追平游标 |      0 |      1,983 |     669 |

[局内玩家交互协议](../adr/0076-player-interaction-protocol.md) · [stdio 实测](../../test/online/mcp-player.test.ts) · [独立 HTTP 会话实测](../../test/online/mcp-player-http.test.ts)
