# 《群雄逐鹿》鸿蒙客户端

本工程使用 [Tauri 上游的 OpenHarmony 实验实现](https://github.com/tauri-apps/tauri/tree/e3bf6eb168bacc7bb5c8c32d923bb8beaf77c92b) 将现有 React 客户端装进 HAP，由 ArkWeb 显示页面。公共引擎、单机控制器、联机协议和安卓构建仍由原工程维护。变更前先看[客户端与宿主的边界](../../../docs/explanation/移动端.md#客户端与宿主的边界)。

## 真机验收

双端共用[移动端形态](../../../docs/design/DESIGN.md#47-移动端形态)的验收标准。发布前复核首页全屏、同版联机、存档、返回、声音和后台恢复，分别记录设备、安装渠道和版本。

按[单局诊断文件](../../../docs/reference/对局日志.md#单局诊断文件)复测局中和历史局的两种保存。先取消一次，再改名保存到选定目录。用文件管理器打开，核对中文、局 ID 和字节数。覆盖安装前保留一局，升级后从首页选中旧局再保存。

以下为历史调试记录。2026-12-30，`cn.oapp.dafung`，版本 2026.12.88。测试机 MLR-AL10，HarmonyOS 7.0，API 26，arm64，2560×1600。系统设备类型为平板。测试包声明手机和平板，开发者后台的发布范围没有变更。

- 本机调试签名、USB 安装、覆盖安装、桌面入口启动、首页返回后台和同进程恢复均通过。覆盖安装后能查到之前的单机对局诊断记录。
- 关中图六席单机局能选都、行军、购地和推进电脑回合。验证了弹窗逐层返回和离局确认。当时的版本进局隐藏系统栏，离局恢复。
- ArkWeb 回报首页与对局配乐开始播放、播放时间前进。36 条对局拟音预热通过，抽查了城防升级第二条试听。仍需人耳确认音量、延迟与混音。
- 当时还没验证手机窄屏和挖孔避让、软键盘、联机、长局帧距和功耗。该调试版隐藏了原生导出与 APK 更新入口，未实测复制摘要。调试安装不验证 AppTest、AppGallery 邀请测试或上架资格。

## 本地重建

从已安装项目依赖的工作区根目录执行。WSL x86_64 需要 Bun、Rustup stable、JDK 17、C/C++ 构建工具、Git、unzip 和 FFmpeg。请预留约 32 GiB，首次构建需要能访问华为、GitHub 和 Rust 依赖源。

1. 从[华为下载中心](https://developer.huawei.com/consumer/cn/download/)取得 Command Line Tools for Linux (x86) 26.0.1.470，放到 `~/.cache/dafung-web/harmony/commandline-tools-linux-x64-26.0.1.470.zip`。
2. 运行 `bash apps/client/harmony/build.sh setup` 校验并解压 API 26 SDK，准备 Rust 目标、ohrs、Tauri CLI 和上游源码。工具链跨工作区复用，工程通过忽略的 `tmp/tauri` 链接到固定提交。使用 Windows 版 FFmpeg 时，给构建命令设置 `DAFUNG_FFMPEG=ffmpeg.exe`。
3. 签名材料只放在 `~/.config/dafung-web/harmony/`，目录权限 700，文件 600。表中各组还需各自的一行 `store.pass`。不要上传私钥、口令、调试包、日志或设备标识。

| 本机命令                                    | 签名材料（相对私有目录）                                                                                          | 结果                                                             |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `bash apps/client/harmony/build.sh build`   | 无                                                                                                                | 未签名 HAP，位于 `gen/ohos/entry/build/default/outputs/default/` |
| `bash apps/client/harmony/build.sh sign`    | `debug.p12`（别名 `dafung-oh-debug`）、`debug.cer`、`phone.p7b`                                                   | 已验签的 `tmp/dafung-debug.hap`，仅供已登记设备                  |
| `bash apps/client/harmony/build.sh release` | `release/` 内的 `release.p12`（别名 `dafung-oh-release`）、`release.cer`、`release.p7b`（分发类型 `app_gallery`） | 已验签的 `tmp/dafung-release.app`，仅本地构建                    |

这些命令均不安装或上传。不要在同一个生成目录并发构建 HAP 和 APP。安装前核对目标设备与同包名应用，保留本机用户数据。正式发布走[双端发版入口](../../../docs/how-to/开发与测试.md#发版)，独立构建目录避免与安卓互相覆盖。

若提示「ArkWeb 适配库与预期不符」，先检查 `apps/client/harmony/gen/ohos/entry/oh_modules/@ohos-rs/ability/src/main/ets/webview/DefaultWebview.ets`。旧版补丁在 `domStorageAccess` 后还调用了 `databaseAccess`。确认只有这处差异时，把 `apps/client/harmony/gen/ohos/` 整体移到工作区 `tmp/` 下的新目录，再运行原命令重新生成工程。发现其他改动时保留现场，先复核依赖版本、存储、系统返回、诊断保存与窗口授权范围。

## 鸿蒙版本与联机

两个壳的 `version`、游戏中显示的版本号和联机协议都使用根目录 [package.json](../../../package.json) 的 `version`。客户端显示本机包内版本，服务器升级后旧客户端仍显示旧号。[版本检查](../../../scripts/harmony-version.ts)核对包名及以下字段。

- `versionName` 与发版号相同。`versionCode` 按安卓默认顺序编码为 `年 × 1000000 + 月 × 1000 + P`。每月的 P 在 0 到 999 之间，越界会拒绝打包。
- 每个新升级码的 `buildVersion` 从字符串 `1` 开始。同一提交续传复用原包。若测试后台已使用该组合，请先核对已上传的版本和摘要，避免重复提交。需要更改代码时按正常流程发下一个双端版本。
- [华为构建版本规则](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apptest-release-testapp-0000002292711385/)区分新版本和只更改构建号的后续构建。双端发版会更新升级码，需预留审核时间，GitHub 公开时间不能当作 AppTest 可安装时间。

## AppTest 邀请测试

[正式发版](../../../docs/how-to/开发与测试.md#发版)默认通过下方 API 分发给已配置的内部组，无需另行授权。发版脚本在公服和 GitHub Release 核验通过后，将本机签名 `.app` 与鸿蒙 ZIP 的唯一条目逐字节比对，再把原包提交到 AppTest。草稿、预检、只构建和单独上传 GitHub 附件均不会触发分发。

以下步骤用于后台核实和处理异常。原包摘要见[发版回执](../../../docs/how-to/开发与测试.md#发版)，版本用 `bun scripts/harmony-version.ts <文件路径>` 核对。

1. 分发前都对照联机服 `GET /health` 的 `version` 与[客户端版本](../../../package.json)。[服务端的 `rejectVersion`](../../server/src/server.ts) 要求发版号完全一致。单机验证可以独立进行。
2. 先打开本应用的「应用测试 → 测试版本列表」，展开各个版本。2026-12-31 实测，旧的 AppGallery 外部邀请测试仍在等待审核时，新的 AppTest 纯内部邀请测试可以保存草稿，但发布时也会被拦截。保留原审核，除非已获授权撤销。切换到 AppTest 后按[华为邀请测试常见问题](https://developer.huawei.com/consumer/cn/doc/App/agc-help-invite-test-faq-0000002363660365/)新建测试版本。
3. 按已授权的范围上传 `.app`，核对「邀请测试」「仅测试」、时间、地区、设备、图标、隐私政策和负责人联系方式。只给团队成员验证时，仅选有该应用权限的内部群组，逐一确认人数和通知对象后保存。若包含外部群组，按[发布测试版本](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apptest-release-testapp-0000002292711385/)提交审核。
4. 分开核对包检查、审核意见和群组状态。2026-12-31 实测，软件包「已达标」后，纯内部群组保存仍会启动自动预审。版本列表可能一直显示「准备提交」，即使审核意见已写入通过。此时打开「测试用户 → 内部测试用户群组 → 管理 → 测试版本」，确认对应构建号显示「正在测试」，避免重复提交。
5. 在同一群组的「测试用户」查看参与状态。「无可用测试版本」时等待状态同步。即使选了发送通知，也可能显示「未发送邀请」。核准收件人和授权范围后可单选该成员「重新邀请」一次，刷新确认「已邀请」。这只说明平台已发出邀请，收件、兑换、安装和后续升级仍要分别核实。

[内部群组](https://developer.huawei.com/consumer/cn/doc/App/agc-help-apptest-create-internalgroup-0000002486254204/)限拥有该应用权限的开发者中心成员。先核实成员的[后台角色权限](https://developer.huawei.com/consumer/cn/doc/app/agc-help-rolepermission-admin-0000002735960450/)，仅需试玩的朋友优先使用外部邀请。

### 通过 API 分发内部测试

本机的 [AppTest 命令](../../../scripts/apptest.ts)使用[华为 Testing API](https://developer.huawei.com/consumer/cn/doc/app/agc-help-test-api-guide-0000002236015562/)。正式发版不含建组、增删成员、对外邀请、发送通知、生成分享链接、撤销审核或上架。以下命令在仓库根目录运行，标签取当前发版号。

| 命令                                | 作用                                                                                                                                                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run apptest check`             | 只读核对包名、应用、[内部群组](https://developer.huawei.com/consumer/cn/doc/app/agc-help-test-api-get-test-grouplist-0000002271000717/)、人数和测试版本，列出群组绑定与审核意见。 |
| `bun run apptest plan v<发版号>`    | 只读核对正式标签、已公开的三项资产、主树本机回执与 APP 原包，检查线上服、安卓公共下载和华为在途版本。                                                                             |
| `bun run apptest publish v<发版号>` | 正式发版自动调用，也可单独补发。核对通过后上传签名原包，等待解析，核对包内版本，绑定指定内部组并按审核状态提交。                                                                  |

新建邀请测试默认采用[华为允许的最长测试期](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apptest-release-testapp-0000002292711385/) 90 天，见 [`MAX_INVITATION_TEST_DAYS`](../../../scripts/apptest-internal.ts)。已保存的测试版本重跑时保留原到期时间。

使用[开发者级 Service Account](https://developer.huawei.com/consumer/cn/doc/app/agc-help-connect-api-obtain-server-auth-0000002271134661/) 和 APP 管理员角色。此权限覆盖开发者名下其他项目。命令按鸿蒙壳的包名和应用名核对 APP ID，并限定已配置的群组 ID、名称和内部类型。项目级客户端即便能取得令牌，查询也可能返回 403。

在本机 `~/.config/dafung-web/apptest/` 保存华为下载的 `service.json` 和 `target.json`。后者的 `appId`、`groupId`、`groupName` 均为字符串，长 ID 不要用数字。目录权限 700、文件 600。不要把密钥、令牌、华为原始响应或回执放入仓库、聊天和构建日志。

- `publish` 自动预检应用、内部组、人数与在途版本。保存后回查版本、包、群组、通知和分享配置。仅在本次保存后仍为「准备提交」且没有审核意见时请求提审。预审、审核或生效中不重复提交。最终可用性按上文的群组页面核实。
- 首次华为写入前独占创建 `~/.local/state/dafung-web/apptest/v<发版号>.json`，记录阶段、摘要与华为返回的 ID。同版任务使用相邻的 `.json.lock` 目录互斥。异常退出时先确认原进程已结束，再处理残留的锁。
- 中断后用 `check` 核对，保留原回执重跑。重跑会对照版本、原包摘要、应用和内部组。尚未请求解析的空草稿可以续传，已有包 ID 的空草稿沿用原包。保存或提交后只回查，不重复建单或提审。创建、解析或提交结果不明时保留现场，在华为后台核实。

## 后续维护

每次发版重建生成工程。保持 Hvigor 守护进程关闭，防止下次构建使用已删除的工作目录。上游 CLI 构建 HAP 时已经编译 Rust，生成工程的 IDE 插件会再以调试模式编译并覆盖发布库。生成 App Pack 时临时关闭重复编译，保留 Hvigor 系统任务，组包后比对 arm64 库并恢复原文件。Hvigor 跳过签名仅指组包阶段，以脚本末尾的验签结果为准。

- [构建脚本](../../../scripts/build-harmony.ts) 复制客户端产物到本壳的 `dist/`，再准备资源和横屏工程。改这里的 ArkTS 源文件，生成目录 `gen/` 会在下次构建时同步。Rust 库名与 `EntryAbility.moduleName` 必须一致。
- Tauri CLI、Rust crate 和上游锁文件取同一提交。本目录独立提交 `Cargo.lock`，锁定 tao、wry。升级时一起核对 N-API、`@ohos-rs/ability` 和 ArkWeb 的本地协议。上游模板未暴露所需开关，构建时只修改工程内安装的 0.4.0-beta.0 副本。源码校验失败时按[本地重建](#本地重建)核对安装副本。
- [原生窗口](./EntryAbility.ets)在加载首页前开启沉浸式布局，隐藏状态栏和底部导航条。页面不再控制鸿蒙系统栏。真机按[移动端形态](../../../docs/design/DESIGN.md#47-移动端形态)复测冷启动、离局回首页和后台恢复，留意挖孔与键盘避让。
- [宿主识别与返回](../src/app/tauri-host.ts) 使用显式注入标记，避免 ArkWeb 的 UA 触发安卓插件。系统返回交给原有弹层栈。减动读 ArkWeb 的媒体查询。
- [诊断保存](./DiagnosticSave.ets)在 ArkWeb 首次加载前注册，只接受游戏页面的诊断文件。通过[系统文件选择器](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/save-user-file/)取得本次文档的临时授权，工作线程负责写入和校验。升级 ArkWeb 时核对调用页面地址、[返回 Promise 的方法](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-guides/web-in-page-app-function-invoking/)和窗口销毁时的注销。
- 直接播放 `tauri://` 音频会触发格式错误。[包内音频](../src/app/fx/arkweb-media.ts) 按清单读取 Blob，复用同文档的对象 URL。升级拟音 `wood_falling_02.ogg` 最后一包缺少时间戳，构建时只在鸿蒙副本解码为 WAV。新增音频时检查预热、播放时间推进和后台暂停。整包预读有冷启动和内存开销。
- 后续先在同一台设备、同一段行军和出牌上对比帧距与触控。若问题集中在宿主插件，保留页面和棋盘。若瓶颈在网页绘制，再单独验证 RNOH 棋盘。DOM、CSS、SVG 和 ArkWeb 桥接届时需替换，规则、协议和演出时序应继续共享。
