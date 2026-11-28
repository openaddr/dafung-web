# 用 MCP 运行测试对局

在已安装依赖的工作区运行 `bun run mcp:player`。MCP 客户端通过标准输入输出启动进程，命令写 `bun`，参数写该工作区的 `scripts/mcp-player.ts` 绝对路径。一个进程可创建多间独立测试房。

## 从开局到终局

这组输入用于复跑完整验收。工具所需的座位凭证是平铺的 `roomId`、`seat`、`seatToken`。`act_as_seat` 还接收 `intent`，可附正在操作的 `observedPoint`。

1. 调用 `create_room`，传入 `{"seats":2,"seed":22,"target":3900}`，记录房主座位凭证和独立的 `clockToken`。用 `join_room` 和房号取得第二席凭证。两席都由游戏分配国号。
2. 用房主凭证调用 `pick_map`，传入 `mapId: "guanzhong"`，再调用 `start_game`。
3. 分别调用 `observe_seat`。轮到某席选都时，从该席的可用候选选第一座，用 `act_as_seat` 发 `selectCapital` 并传入候选的 `tileIndex`，再发 `{"type":"confirm"}`。
4. 首个出牌席从本席选项找「横征暴敛」的 `handIndex`，依次发 `selectCard`、`confirm` 和 `pass`。用房号和 `clockToken` 调用 `advance_room_clock`，传入 `ms: 1000`，让房间完成自动起摇和行军。
5. 行动席在赤壁确认 `{"type":"chooseLand","command":"buyProperty"}`。两席再查 `observe_seat`，应看到赤壁入册和本局终局。胜者为 `p0`，现金 3,900 两，判胜原因为 `TargetNetWorth`。

## 观察、回执与恢复

- `list_maps` 列出可用地图。`observe_seat` 返回房间信息、本席视图、测试房时钟 `nowMs` 和新到的本席事件。加 `details: true` 可查看沙盘、诸侯资料及战报。资格、选项、已确认步骤和倒计时均由房间下发。
- `act_as_seat` 草选时返回 `draft`，当前不可操作时返回 `unavailable` 和原因。影响局面的动作返回座位提交 `submission` 和回执 `receipt`。把原 `submission` 交给 `submit_as_seat` 可以复验同一回执，拒绝原因可读 `reasonCode` 和 `reason`。
- `disconnect_seat` 结束这条连接。用原凭证调用 `reconnect_seat` 可恢复原座位、当前局面和仍然有效的步骤。需要验证重复提交时，`submit_as_seat` 接收原编号和原决策点，回执来自同一房间入口。
- `advance_room_clock` 只推进指定测试房的房间时钟。自动行动、代答及反应截止按原规则处理。房主可用 `dismiss_room` 解散房间。

自动复跑使用 `bun test test/online/mcp-player.test.ts`。 [局内玩家交互协议](../adr/0076-player-interaction-protocol.md) · [真实 MCP 验收](../../test/online/mcp-player.test.ts)
