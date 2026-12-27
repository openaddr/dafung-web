# ADR-0075 响应窗公告与锦囊演出的数据契约

2026-11-26 接受，2026-11-27 实施。2026-11-29 随 [#1710](https://github.com/openaddr/dafung-web/issues/1710) 改为整张识破，随 [#1751](https://github.com/openaddr/dafung-web/issues/1751) 接入沙盘亮牌。

出牌指示线曾把座位号当作城格号，识破结果线也曾因后续宣布覆盖游标而丢失。权威分别交付开窗公告、出牌宣布和识破结算的事实，实时与重连后收到的新事件走同一演出通路。见[联机架构](../explanation/联机架构.md)与[事件流同步模型](./0020-event-stream-sync-model.md)。

## 响应窗公告

- 权威公布原锦囊的影响范围。普通单城锦囊按城格公布目标城，火烧连营分别公布火源和受击城，横征暴敛按座位公布被征收者。反识破继续公开原锦囊的范围、本环出牌者以及本环站住时原锦囊作废或恢复。公告的 `counter.previous` 按先后记录本环之前每一张实际打出的识破，每项仅含出牌席 `seat` 与牌名 `cardId`。第一张识破的该列表为空。本环的出牌席与牌名读公告自身的 `userSeat` 和 `cardId`。
- 用牌应答指定锦囊牌名和手牌位置。识破窗内多席用牌时，只有座次最先的一席打出所选的那张。拼点窗内各席打出的牌都消耗。实际出牌席与牌名公开，牌位只交付持牌席。反识破逐环分配新窗号与权威截止，公开的 `counter.rootSeq` 沿用原锦囊的窗号。在同一实际回合重连时，近期播报用这个窗号把后续收到的结果接回原行动。见[反识破反应链](./0060-counter-counter-reaction-chain.md)。
- `reactionAnswered` 的提交内容只交付应答席。收窗时，其他席收到 `seat: null` 的同类事件，仅携带实际扣牌清单 `spentCards` 和公共时序。末答席即使未获采用也能回读自己的提交。识破和拼点按清单扣牌，无人出牌时清单为空。
- [行军拦检](../reference/rules/03-回合与行军.md#途经他人城池拦检半路杀出281)的 `reactionAnswered.spentCards` 一律为空，选当前城也一样。若选择前方的城，行人可能提前停下，收窗时扣牌会泄露城主的选择。只有城主本人收到 `reactionAnswered.targetTileIndex`，可从座位摘要的 `marchTargetTileIndex` 恢复已确认的城格。
- 实际拦停时，副本按 `marchArrived.interceptedBy` 扣牌。其中 `seat`、`cardId` 公开，`handIndex` 只发给出牌席。未走到所选城池就保留原牌。各席在行军结束时清除本人标记。见[同步模型](../explanation/联机架构.md#5-同步模型)。

## 锦囊演出

- 原锦囊的出牌指示线读 `jinnangAnnounced`。普通单城锦囊用 `targetTiles` 定位城格，席位目标用 `targetSeats` 定位棋子。火烧连营从出牌者当时的棋子位置连到 `fireWall.sourceTileIndex`，火源无主或免伤时也照常连线。
- 火烧连营（#1962）的 `targetTiles` 按驿道顺序列出可受击城，无受击城时为空数组。`fireWall.ownerSeats` 按这批城的原城主去重，用于同步点亮国号，`fireWall.ownTiles` 记录其中的出牌者己城。`targetSeats` 仍含范围内免伤城的城主，供「处变不惊」等宣布时机判定。识破资格仍按有效受击城主、出牌席和持牌情况判定。
- 草选仅本席可见。确认后即使无人应答也公布火源与范围。有响应窗时，原窗、每环反识破和重连摘要沿用 `targets.fireWall` 与 `targets.ids`。未决时只标范围，整张作废保留原燃烧，放行或反识破恢复后才呈现实际城损和燃烧。
- 识破与反识破的结果线读 `jinnangVoided`，从生效识破者的棋子指向被拆锦囊使用者的棋子。事件同时携带被拆锦囊与作废或落空判词。链终恢复原锦囊时，随原锦囊结算发出 `jinnangRestored`。
- 亮牌按公开事件顺序播放，同一批内以及连续事件批沿用相同节奏。半路杀出随实际拦停亮牌，收窗后仍要续行时只演已确认的路段。本席应答沿用当前窗的权威时限。活窗优先于过时的牌和指示线。
- [#1961](https://github.com/openaddr/dafung-web/issues/1961) 用对局和原窗号区分同名连发。收窗仅按 `spentCards` 追加识破。重连或校准从活窗公告一次静摆原牌、历次识破和当前牌，后续拆招接着入叠。链中只展示待定关系，链终先交代生效的拆牌指向，再按判词恢复原牌或盖印收线。整叠和终判留到下一次主行动，活窗始终优先。

## 验收

原锦囊加五张识破在合批、跨批与重连时的顺序一致，未采用的应答始终不入叠。见[亮牌与恢复](../../test/presentation/public-cards.test.ts)。真实座位应答经过 JSON 提交给权威房间，由事件批同步到各席副本。测试核对牌位、座次裁决、换窗与倒计时、燃烧、收支和逐席隐私。无主长安作火源，晋阳和幽州同属一席时，出牌线止于长安，晋阳和幽州同时公开，城主国号只亮一次。冲车选中敌城后，线端落在该城。反识破恢复冲车后，城损仍归原出牌诸侯。见[真实联机应答](../../test/online/reaction-submission.test.ts)、[事件折叠](../../test/online/event-fold.test.ts)、[演出](../../test/presentation/presentation.test.ts)和[城损演出](../../test/presentation/city-damage-audio.test.ts)用例。
