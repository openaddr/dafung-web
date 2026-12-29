# 音效与背景音乐

首页「音效试听」的主行与对局共用成品。每条都使用网络录音，经裁剪、均衡、移调或叠加制成。根目录的 Ogg 是录音素材，`playback/` 存放可直接播放的成品。[客户端构建](../../../../../scripts/bundle-client.ts)只收录对局和试听目录引用的 Ogg，纯制作素材留在仓库。[音效成品配置](../../../src/app/fx/sound-clips.ts)

内置试听候选沿用仓内录音，按原录音与成品最响的 100 毫秒配平试听音量，可在试听目录为同一事件登记多个版本。[试听目录](../../../src/app/screens/sound/sound-catalog.ts)

## 试听条目与录音来源

| 试听条目 | 使用的录音 |
| --- | --- |
| 锦囊入手 | [展开卷纸][paper] |
| 城防升级 | [木门把手扣合][latch] |
| 重连提示、末段提醒 | [轻叩陶杯][ceramic] |
| 开窗轻叩 | [轻叩陶杯][ceramic]、[木块敲击][woodblock] |
| 石印（含探得珍宝） | [钤印][seal] |
| 起兵短号、称帝落印与短号 | [圆号实录][horn]。称帝时加[钤印][seal] |
| 骰签落定 | [木块敲击][woodblock] |
| 判词磬·中性、判词磬·己胜、判词磬·己败 | [敲击颂钵][bowl]、[木块敲击][woodblock] |
| 购地成交 | [钤印][seal]、[掌中摇硬币][coinshake] |
| 城池受击 | [石击][stone] |
| 破防 | [碎石][crash]、[大鼓][drum] |
| 攻陷 | [断木][splinter]、[旗帛拍动][cloth]、[木门把手扣合][latch]、[大鼓][drum] |
| 银两归账 | [硬币落到木地板][coin]、[木块敲击][woodblock] |
| 失去银子 | [布料拍动][cloth]、[掌中摇硬币][coinshake] |
| 铜钱交接 | [硬币落到木地板][coin]、[掌中摇硬币][coinshake] |
| 账册合拢 | [展开卷纸][paper]、[钤印][seal]、[木门把手扣合][latch] |
| 识破铜扣、反识破回音 | [金属搭扣][clasp]、[敲击颂钵][bowl] |
| 终局单鼓 | [大鼓][drum] |
| 倒旗起锣 | [锣声][gong] |
| 撒币短响 | [硬币入盒][coinsbox] |

## 银两与纸声的制作和试听

从仓库根运行 `bun scripts/build-sound-clips.ts coin pay jinnangDraw`。三条都直接取上表的原录音。每次触发只播放一条成品，叠加与渐隐在生成时完成。

| 条目 | 制作与辨认 | 最响 100 毫秒 |
| --- | --- | --- |
| 银两归账 | 单枚硬币先落下，低一些的木响托住起音，最后轻轻弹起。 | −38.7 dBFS |
| 失去银子 | 放慢摇钱声，保留短促的金属响，收尾留给布料摩擦。 | −36.9 dBFS |
| 铜钱交接 | 保留掌心的碎响接碰币，和单枚落木对照。 | −36.9 dBFS |
| 锦囊入手 | 纸边的清响下叠一层放慢的卷纸声，拉长纸面划过的部分。 | −36.9 dBFS |

上表取原速成品按局内增益播放时，滑动 100 毫秒窗口的最大均方根。首页主行和「对局成品」用同一增益。切到内置原录音时按[试听目录](../../../src/app/screens/sound/sound-catalog.ts)单独配平。本机导入的归账录音按 0.8 倍试听，制作同响度对照文件时须提前放大至 1.25 倍。失去银子、锦囊入手的本机录音按原音量试听。

## 背景音乐目录

背景音乐的 MP3 放在 `music/` 下。播放文件由[曲目配置](../../../src/app/fx/background-music-tracks.ts)指定，添加或更换文件时更新对应路径，并在素材账本登记来源。

| 目录           | 场景             |
| -------------- | ---------------- |
| `music/home/`  | 首页、单机准备页 |
| `music/room/`  | 联机房间         |
| `music/match/` | 对局             |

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

改配方后，从仓库根运行 `bun scripts/build-sound-clips.ts [音效事件 ...]` 生成并提交对应成品。脚本用 ffmpeg 读已登记的录音，常规构建直接使用仓内成品。

从 Freesound 或 Wikimedia Commons 导入录音用 [fetch-asset.ts](../../../../../scripts/fetch-asset.ts)。从[音效素材索引](../../../../../docs/reference/音效素材索引.md#已有游戏采用的音效)里的素材包选取单条录音时，在 [CREDITS.md](../CREDITS.md) 登记原始文件名、作者、授权、素材包链接和游戏采用记录，并同步 [manifest.json](../manifest.json)。`source` 指向原作者的素材页。退役后删录音文件，保留来源记录。

[paper]: https://freesound.org/s/710764/
[latch]: https://freesound.org/s/104019/
[ceramic]: https://freesound.org/s/706536/
[seal]: https://freesound.org/s/759526/
[horn]: https://freesound.org/s/373255/
[woodblock]: https://commons.wikimedia.org/wiki/File:Blok_music.ogg
[bowl]: https://freesound.org/s/271370/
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
