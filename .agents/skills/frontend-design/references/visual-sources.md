# 参考库与素材

先看用户给的图和仓内同类成品。需要新构图、可比案例或可复用素材时，带着一个问题去找图，例如「查牌时怎样还能看见目标城」。单改间距无需外搜。检索用公开关键词，不上传项目文件或未公开截图。

## 看设计

- **实际游戏界面**。在 [Interface In Game](https://interfaceingame.com/) 按游戏和操作找画面。回合提示看[阿门罗](https://interfaceingame.com/screenshots/armello-ambers-turn/)。研究对局中查阅信息会挡住哪里，对照云顶之弈手游的[备战](https://interfaceingame.com/screenshots/teamfight-tactics-mobile-prepare-fight/)和[羁绊说明](https://interfaceingame.com/screenshots/teamfight-tactics-mobile-moonlight-information/)。[符文之地传说手游卡牌详情](https://interfaceingame.com/screenshots/legends-of-runeterra-mobile-card-information/)属于收藏界面，适合研究牌面层级，不能据此判断对局遮挡。
- **探索整套构图**。从 [OpenGame 策略游戏](https://opengame.io/gui/genre/strategy) 按视角、类型和屏幕用途筛选，比较同一套主屏与弹层。标明是 [AI 生成的参考稿](https://opengame.io/blog/introducing-opengame-gui)，不能据此推断实机手感。已有 [OpenGame MCP](https://opengame.io/gui/for/mcp-server) 时可用 `search_screens` 找候选，再用 `get_screen` 看图，无需安装或修改配置。

打开具体画面再判断。给出原页链接、看到的做法、它解决的问题和在本作如何取舍。例如借鉴查牌时保留的场景线索，在右翼展示详情，核对中央目标仍可辨。无法查看原图时只列为候选。商业游戏截图和概念稿用于分析，保留本作的构图语言和原创图形，不截取或描摹游戏素材。

## 找能放进 APK 的素材

先在[素材清单](../../../../apps/client/public/assets/manifest.json)查同类资源，核对文件仍在使用、实际裁切效果及授权范围。缺少合适素材时优先在 [Wikimedia Commons](https://commons.wikimedia.org/) 按器物名和年代找原件，按[文件页复用指南](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)核对。也可以按用途直达以下来源。

- **器物、纹饰与画心**。在[大都会博物馆](https://www.metmuseum.org/art/collection)搜 `Han dynasty bronze mirror`，如[汉代铜镜](https://www.metmuseum.org/art/collection/search/61420)，核对作品页的 Public Domain 标记与[开放政策](https://www.metmuseum.org/hubs/open-access)。在[台北故宫](https://digitalarchive.npm.gov.tw/opendata)搜「獸面紋」「玉印」。同一件[獸面紋尊](https://digitalarchive.npm.gov.tw/opendata/Pub/Detail/3366?dep=U&mode=full)的低阶图像标注 CC0，中阶图像标注 CC BY 4.0，按实际下载版本核对署名。
- **骰子、盾牌与操作图标**。先看 Kenney 的 [Board Game Icons](https://kenney.nl/assets/board-game-icons) 和 [UI Pack](https://kenney.nl/assets/ui-pack) 两个 CC0 包。补缺可查 [Game-icons](https://game-icons.net/tags/dice.html)，逐件看作者与许可，例如[骰盾](https://game-icons.net/1x1/delapouite/dice-shield.html)标注 Delapouite、CC BY 3.0。按目标尺寸判断轮廓、线宽和墨底对比。

## 复用前后

1. 只有选材需求时，列出用途、原件页、作者、具体许可及改动建议。区分能直接用、需满足署名等条件和仅供参考的候选。
2. 实际采用前核对具体文件是否允许预期用途、修改和随 APK 分发，以及署名、许可链接和相同方式共享等要求。下载按钮或免费检索不构成授权。无法确认时说明缺口，继续寻找明确授权的替代素材或设计原创方案。
3. 匹配用途且满足许可条件的素材可以直接复用。按[授权纪律](../../../../apps/client/public/assets/CREDITS.md#授权纪律)用[素材工具](../../../../scripts/fetch-asset.ts)导入，核对清单和署名记录。Commons 已选定原件时用 `--commons-file`。用 `--local` 导入时补齐原始链接、作者、许可版本和改动记录，保留 `review_required` 待人工复核。检查离线打包、透明边缘和缩放后的可读性。
