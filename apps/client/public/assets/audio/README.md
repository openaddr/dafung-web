# 音效与背景音乐

根目录的 Ogg 是录音素材，`playback/` 存放按[音效成品配置](../../../src/app/fx/sound-clips.ts)制作的成品。[客户端构建](../../../../../scripts/bundle-client.ts)只收录对局和试听目录引用的 Ogg，纯制作素材留在仓库。首页试听方式见[播放与验收](../../../../../docs/design/音效设计.md#播放与验收)。

旧版成品保留原来的播放增益。另供试听的原录音按最响的 100 毫秒与成品配平音量。两类对照都只供试听，不参与对局预热和选取。[试听目录](../../../src/app/screens/sound/sound-catalog.ts)

## 试听条目与录音来源

| 试听条目 | 使用的录音 |
| --- | --- |
| 锦囊入手 | [两条滑牌和一条扇牌][cards]轮换，保留[展开卷纸][paper]和旧版纸擦供对照。见[锦囊入手](#锦囊入手) |
| 城防升级 | [三条木声][wood]轮换，每条自带两记扣合。保留[木门把手][latch]制成的旧版。见[城防升级和城池受击](#城防升级和城池受击) |
| 重连提示、末段提醒 | [轻叩陶杯][ceramic]。重连下行，末段[同音双叩](#应答与攻陷) |
| 开窗轻叩 | [轻叩陶杯][ceramic]、[木块敲击][woodblock] |
| 石印（含探得珍宝） | [钤印][seal] |
| 起兵短号、称帝落印与短号 | [圆号实录][horn]。称帝时加[钤印][seal] |
| 骰签落定 | [三条木击][impact]轮换，保留[旧版木块敲击][woodblock]供试听对照。见[骰签落定](#骰签落定) |
| 判词磬·中性、判词磬·己胜、判词磬·己败 | [敲击颂钵][bowl]、[木块敲击][woodblock] |
| 购地成交 | [钤印][seal]、[掌中摇硬币][coinshake] |
| 城池受击 | [三条短石击][rpg]轮换，保留旧版和[石击原录音][stone]。见[城防升级和城池受击](#城防升级和城池受击) |
| 破防 | [碎石][crash]、[大鼓][drum] |
| 攻陷 | [断木][splinter]、[旗帛拍动][cloth]、[木门把手扣合][latch]、[大鼓][drum]。见[展旗](#应答与攻陷) |
| 银两归账 | [三条落币][rpg]轮换。保留[硬币落到木地板][coin]和旧版落币加[木击][woodblock]供对照 |
| 失去银子 | [布料拍动][cloth]、[掌中摇硬币][coinshake] |
| 铜钱交接 | [两条掌心轻碰][handlecoins]轮换。旧版用[掌中摇硬币][coinshake]和[落币][coin] |
| 账册合拢 | [展开卷纸][paper]、[钤印][seal]、[木门把手扣合][latch] |
| 识破铜扣、反识破回音 | [金属搭扣][clasp]、[敲击颂钵][bowl] |
| 终局单鼓 | [大鼓][drum]，保留[均衡前的单鼓](#倒旗锣声和终局单鼓) |
| 倒旗起锣 | [锣声][gong]，保留[均衡前的锣声](#倒旗锣声和终局单鼓) |
| 撒币短响 | [硬币入盒][coinsbox] |

## 骰签落定

[Kenney 的轻木击][impact]按包内编号 000、001、002 对应「候选」中的对局成品 1、2、3。[原包与游戏采用记录](../CREDITS.md)已核对。三条的起音峰值都在前 2 毫秒，原始解码峰值超过满幅，故在转码前分别降到目标响度，保留开头，裁短末尾并渐隐。配方见 [`woodTap`](../../../src/app/fx/sound-clips.ts)。旧版对照沿用 `woodblock-hit.ogg` 的 8–130 毫秒片段，最后 32 毫秒渐隐，按旧增益原速试听。

按局内增益解码到 48 kHz 单声道，旧版最响 100 毫秒为 −30.32 dBFS，新版依次为 −30.38、−30.30、−30.32 dBFS。新版用三次不同的木击替换同一录音的随机变调。按[拼点落签间隔](../../../src/app/fx/timings.ts)错开四席，常速下三条的余音均在下一拍前结束。木击主频从约 848 Hz 降至 307–349 Hz，安卓外放重点对照能否听清每支签面的落点。

## 锦囊入手

[Kenney 的纸声][cards]在「候选」中按 `card-slide-5`、`card-slide-7`、`card-fan-1` 的顺序逐条试听。[原包与游戏采用记录](../CREDITS.md)已核对。同包的滑牌 1、3 主要听到牌落桌，在短石击和木击之间不易辨认。滑牌 5、7 能先听到纸边擦过。扇牌只取末尾的一擦，避开前段的连续翻动。三条都按原速裁剪、调响度并渐隐，见 [`cardEdge`](../../../src/app/fx/sound-clips.ts)。

按局内增益解码到 48 kHz 单声道，旧版双层卷纸最响 100 毫秒为 −36.94 dBFS，新版依次为 −36.90、−36.99、−36.94 dBFS。三条的峰值在开播后 43–56 毫秒，主体都在前 90 毫秒内。用安卓外放对照归账后入手和起兵后首摸，重点听配乐较响时第一条的纸擦能否听清。旧版 `playback/jinnang-draw.ogg` 和 `scroll-unroll.ogg` 原录音保留在「候选」，本机录音仍按原音量试听。

## 城防升级和城池受击

首页「候选」中的对局成品按下表顺序试听。两种事件各自轮换，连响时跳过上一条。每条取一段原声，按原速裁剪、调响度和渐隐。[配方](../../../src/app/fx/sound-clips.ts)见 `woodLatch` 和 `stoneHit`，[录音来源和游戏采用记录](../CREDITS.md)已核对。按局内增益解码到 48 kHz 单声道，比较最响 100 毫秒的均方根。

| 事件 | 对局成品 1、2、3 | 新版（dBFS） | 旧版试听（dBFS） |
| --- | --- | --- | --- |
| 城防升级 | `wood_misc_01`、`wood_falling_02`、`wood_falling_04` | −30.26、−30.25、−30.26 | `playback/property-upgrade.ogg` −30.26 |
| 城池受击 | `stones_01`、`stones_02`、`stones_03` | −34.42、−34.40、−34.39 | `playback/city-hit.ogg` −34.40 |

升级的两记重音相隔约 100 毫秒，只触发一次播放。对照过同包的 `wood_hit_01`、`wood_hit_04` 和 `lock_open_01`，前两条只有一记，后一条有明显的金属刮擦。新版的第二记比旧版清亮，紧接受击时仍能听出先扣木、再碰石。

普通受击只取石块相碰的一瞬，剪掉后续滚落。`stones_04` 的亮响与归账的 `item_coins_04` 相近，未采用。三次受击穿插归账时，旧版重复同一记闷响，新版从干脆的短碰到略带细碎声，都比破防更轻、更短。安卓外放和耳机重点听连续攻城是否刺耳，第三条石击紧接应答时能否分清末段双叩。

## 银两与纸声的制作和试听

从仓库根运行 `bun scripts/build-sound-clips.ts coin pay cashTransfer jinnangDraw`。每次触发只播放一条成品，叠加与渐隐在生成时完成。

| 条目 | 制作与辨认 | 最响 100 毫秒 |
| --- | --- | --- |
| 银两归账 | [rubberduck 的落币][rpg]按编号 01、03、04 试听。只取落下和轻弹，峰值在开播后 5–9 毫秒。 | −38.75、−38.66、−38.73 dBFS |
| 失去银子 | 放慢摇钱声，保留短促的金属响，收尾留给布料摩擦。 | −36.9 dBFS |
| 铜钱交接 | [Kenney 的掌心轻碰][handlecoins]按 `handleCoins`、`handleCoins2` 试听。第一条避开开头的尖响，两条都留几下相连的轻碰。 | −36.86、−36.93 dBFS |
| 锦囊入手 | [三条纸声](#锦囊入手)轮换，同一次摸两张也只响一次。 | −36.9 dBFS |

上表取原速成品按局内增益播放时，滑动 100 毫秒窗口的最大均方根。归账与交接各条只取一段原声，[配方](../../../src/app/fx/sound-clips.ts)见 `coinDrop` 和 `coinHandoff`。[来源与游戏采用记录](../CREDITS.md)已核对。

同响度对照时，落币 02 的低音较重，紧接骰签时不易分清。选用的三条在 3–8 kHz 保留更多碰币声，常速下同拍归账后接摸牌时，落币余音在纸声前结束。交接两条都有较密的金属声，缺少入袋时的布料摩擦，所以失去银子仍用原版。安卓外放重点对照[补给紧接碎石](../../../../../docs/design/音效设计.md#沙盘城池攻防)、攻陷后分银和交接紧接守城收益。

「候选」保留旧版归账 `playback/coin-drop.ogg`（−38.74 dBFS）和旧版交接 `playback/cash-transfer.ogg`（−36.87 dBFS）。首页主行和「对局成品」用同一增益。切到内置原录音时按[试听目录](../../../src/app/screens/sound/sound-catalog.ts)单独配平。本机导入的归账录音按 0.8 倍试听，制作同响度对照文件时须提前放大至 1.25 倍。失去银子、铜钱交接和锦囊入手的本机录音按原音量试听。

## 应答与攻陷

开窗与末段都用[陶杯][ceramic]，靠节奏区分。开窗保留一记木声衬底的轻叩。末段的两下陶杯声同音高，相隔约 61 毫秒，第二下稍重。两下合成一条，与旧版单叩等长。最响 100 毫秒分别约为开窗 −35.77、末段 −35.73 dBFS。重连提示仍用下行双音。

攻陷保留断木起音，随后接[旗帛录音][cloth]开头两次拍动。原片后段的布响容易听成第二次木击，过度放慢又会盖住追帧时的分银。成品把低频风声滤掉，断木后约 188 毫秒开始展旗，最响 100 毫秒维持 −22.9 dBFS。与破防的碎石尾声对照时，重点听追帧中多城奖励的第一记落币。

末段与攻陷均按重新混制计。[生成脚本](../../../../../scripts/build-sound-clips.ts)中的 `mixes.reactionTick` 和 `mixes.cityConquest` 定义两次叩击的间隔、旗帛起点与收尾。

## 倒旗锣声和终局单鼓

保留[锣][gong]与[大鼓][drum]各自的原录音、起音位置和尾长。对照过的其他录音中，有的削弱低频后更难听清起音，有的锣声余响会盖住撒币。对局版在转码前提升 750 Hz 附近的中频，再按全频最响的 100 毫秒配回旧版响度。[均衡与增益](../../../../../scripts/build-sound-clips.ts)见 `strikeGain`。同一原片跳过均衡，生成「候选」里的旧版。

按原速和实际播放增益解码为 48 kHz 单声道，比较最响 100 毫秒的均方根电平。限频列用四阶 300 Hz 高通模拟低频衰减，仍须用安卓外放和耳机实听。

| 对照（旧版 → 对局版） | 全频（dBFS） | 限频（dBFS） |
| --- | --- | --- |
| 倒旗锣声 | −28.75 → −28.73 | −36.23 → −33.40 |
| 终局单鼓 | −21.51 → −21.50 | −30.86 → −27.96 |

## 背景音乐目录

背景音乐的 MP3 放在 `music/` 下。播放文件由[曲目配置](../../../src/app/fx/background-music-tracks.ts)指定，添加或更换文件时更新对应路径，并在素材账本登记来源。

| 目录 | 场景 | 曲目增益 | 默认档整曲响度 |
| --- | --- | --- | --- |
| `music/home/` | 首页、单机准备页 | 0 dB | −35.2 LUFS |
| `music/room/` | 联机房间 | −2 dB | −35.3 LUFS |
| `music/match/` | 选都与正式回合 | −6 dB | −36.0 LUFS |

[播放音量](../../../src/app/fx/background-music-tracks.ts)由 `backgroundMusicVolume` 结合玩家所选百分比和 `TRACK_GAIN_DB` 计算。超过默认档后，三曲的额外衰减随档位线性增加，满档时额外降低 4 dB。音量仍随滑杆升高，给首页和房间的单声道尖峰、对局中的攻陷重音留出余量。

### 灵昌城循环版

对局只循环播放[这一条 MP3](music/match/match-bgm.mp3)。原曲首尾的重拍约在 1.52 秒和 57.56 秒。取前 60.3 秒，让曲尾余响与下一圈的引子等功率交叠 1.3 秒，在重拍前完成渐变。循环长 59 秒，两次重拍之间留约 3 秒。文件边界放在交叠开始后 0.6 秒的弱音处，两端各渐变 25 毫秒。原曲解码峰值超过满刻度，重编码前只限制尖峰，保持整体响度。

在有完整 Git 历史的工作区根目录用 Bash 重建。每次从[入库原曲](https://github.com/openaddr/dafung-web/blob/ece395e1497b0adab0c9721978173f4b9f9f3d2a/apps/client/public/assets/audio/music/match/match-bgm.mp3)取材，避免反复有损编码。成品使用 FFmpeg 9.0.2 和 libmp3lame，解码为 44.1 kHz 双声道，每声道 2,601,900 个采样点。

```bash
(
  set -e
  track=apps/client/public/assets/audio/music/match/match-bgm.mp3
  mkdir -p "$PWD/tmp"
  git show "ece395e1497b0adab0c9721978173f4b9f9f3d2a:$track" > "$PWD/tmp/lingchang-original.mp3"
  echo 'b894df5dd72431d7b9fe7b8cc2155099ae6b99f645d87725ed132bb30ba58f98  tmp/lingchang-original.mp3' | sha256sum -c -
  ffmpeg -v error -y -i "$PWD/tmp/lingchang-original.mp3" -filter_complex '
    atrim=end=60.3,asplit=3[a][b][c];
    [a][b]acrossfade=d=1.3:c1=qsin:c2=qsin[ab];
    [ab][c]acrossfade=d=1.3:c1=qsin:c2=qsin,
    atrim=start=59.6:duration=59,asetpts=N/SR/TB,
    afade=t=in:d=0.025,afade=t=out:st=58.975:d=0.025,
    alimiter=limit=0.94:attack=0.8:release=5:level=0:latency=1
  ' -c:a libmp3lame -q:a 1 -fflags +bitexact "$PWD/tmp/lingchang-loop.mp3"
  mv "$PWD/tmp/lingchang-loop.mp3" "$PWD/$track"
)
```

## 维护

改配方后，从仓库根运行 `bun scripts/build-sound-clips.ts [音效事件 ...]` 生成并提交对应成品。脚本用 ffmpeg 读已登记的录音，按事件一起生成对局成品和旧版对照。省略事件名会重建整个 `playback/` 目录中的成品。常规构建直接使用仓内成品。

### 给已有事件增加录音

1. 在[成品配置](../../../src/app/fx/sound-clips.ts)保留第一条录音，按展示顺序将其余单条录音放入同一事件的 `alternatives`。文件名各异。需要裁剪时，`trim.gain` 在转码前调响度，`volume` 在播放时生效。用 `bun scripts/build-sound-clips.ts diceLand` 重建骰签，其他事件替换末尾的事件名。
2. `soundClipsFor(event)` 供转码、打包、预热、[对局轮换](../../../../../docs/design/音效设计.md#对局密度)和试听清单共用。保留旧版成品时，把文件和配方登记在同一配置的 `ORIGINAL_CLIPS`，在[试听目录](../../../src/app/screens/sound/sound-catalog.ts)用 `original` 引用。原录音直接登记在试听目录。本机导入音量单独保留。
3. 用 `bun scripts/bun-release.ts --files test/presentation/audio-mapping.test.ts test/wiring/sound-rotation.test.ts test/wiring/sound-menu-wiring.test.tsx` 检查录音、轮换和试听。打包验证用 `DAFUNG_SLOW=1 bun test test/infra/build-dist.test.ts -t 'build:client 产出'`。在 APK 逐条重听，再对照连续触发、取消和切回前台。核对落点的接线测试可用 [`soundEventOf`](../../../../../test/wiring/record-audio.ts) 识别同一事件的各条成品。

从 Freesound 或 Wikimedia Commons 导入录音用 [fetch-asset.ts](../../../../../scripts/fetch-asset.ts)。从[音效素材索引](../../../../../docs/reference/音效素材索引.md#已有游戏采用的音效)里的素材包选取单条录音时，在 [CREDITS.md](../CREDITS.md) 登记原始文件名、作者、授权、素材包链接和游戏采用记录，并同步 [manifest.json](../manifest.json)。`source` 指向原作者的素材页。退役后删录音文件，保留来源记录。

[paper]: https://freesound.org/s/710764/
[cards]: https://kenney.nl/assets/casino-audio
[latch]: https://freesound.org/s/104019/
[ceramic]: https://freesound.org/s/706536/
[seal]: https://freesound.org/s/759526/
[horn]: https://freesound.org/s/373255/
[woodblock]: https://commons.wikimedia.org/wiki/File:Blok_music.ogg
[impact]: https://kenney.nl/assets/impact-sounds
[bowl]: https://freesound.org/s/271370/
[wood]: https://opengameart.org/content/100-cc0-metal-and-wood-sfx
[rpg]: https://opengameart.org/content/80-cc0-rpg-sfx
[handlecoins]: https://kenney.nl/assets/rpg-audio
[coinshake]: https://commons.wikimedia.org/wiki/File:Shaking_coins_in_palm.ogg
[stone]: https://freesound.org/s/431019/
[crash]: https://freesound.org/s/711657/
[drum]: https://freesound.org/s/375259/
[splinter]: https://freesound.org/s/774268/
[cloth]: https://freesound.org/s/844390/
[coin]: https://commons.wikimedia.org/wiki/File:Coin_dropped_on_wooden_floor.ogg
[clasp]: https://freesound.org/s/822397/
[gong]: https://commons.wikimedia.org/wiki/File:Gong55.ogg
[coinsbox]: https://freesound.org/s/190945/
