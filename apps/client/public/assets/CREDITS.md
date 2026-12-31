# 素材来源与授权(CREDITS)

这里记录客户端素材的来源与授权，机器可读字段见[素材清单](manifest.json)。[素材工具](../../../../scripts/fetch-asset.ts)导入时自动追加记录。音效包的登记见[音效维护](audio/README.md#维护)，项目生成素材的登记见[纹理素材](textures/README.md)。
各试听条目使用的录音见[音效素材表](audio/README.md#试听条目与录音来源)。
已下架素材的历史授权和来源见上一发布版的[素材登记](https://github.com/openaddr/dafung-web/blob/v2026.12.5/apps/client/public/assets/CREDITS.md)和[清单](https://github.com/openaddr/dafung-web/blob/v2026.12.5/apps/client/public/assets/manifest.json)。

## 授权纪律

- 音效按[选材与制作](../../../../docs/design/音效设计.md#选材与制作)选取，其他外部素材优先取 **Wikimedia Commons**。均记录授权和作者。
- 推断不出授权的条目在 manifest 标 `review_required: true`,**APK 公开发布前必须人工复核**。
- 矢量 SVG 优先(体积小、与水墨风格统一、授权清晰)。

## 条目

<!-- fetch-asset.ts 从此处向下追加 -->

- **texture:qianli-jiangshan** — Public domain / 王希孟(Wang Ximeng,北宋) — 157306B (1920×410, image/webp;Commons 1920px thumb → webp q82) — [source](<https://commons.wikimedia.org/wiki/File:1e_Wang_Ximeng._A_Thousand_Li_of_Rivers_and_Mountains._(51,3x1191,5cm)1113._(section)_Palace_museum,_Beijing.jpg>) — 2026-08-30 ⚠️ 已退役(2026-10-14 #516:玄墨鎏金方向古画横带下架,深色素材接位;文件已删,条目留档)
- **audio:stamp-seal** — CC0 / Cerise_Virtuelle (Freesound) — 13713B (ogg) — [source](https://freesound.org/s/759526/) — 2026-08-30
- **audio:scroll-unroll** — CC0 / leoanderson67 (Freesound) — 47184B (ogg) — [source](https://freesound.org/s/710764/) — 2026-08-30
- **font:wenkai** — SIL OFL 1.1 / Lxgw(LXGW WenKai);打包 Chawye Hsu — 2856992B(59 分片 woff2,Regular;分片集按项目文本语料筛选,Light 未取) — [source](https://github.com/chawyehsu/lxgw-wenkai-webfont) — 2026-08-30
- **font:kuhei** — 免费商用(站酷字体系列:可商用,不可转售/注册商标)/ 站酷 ZCOOL(站酷酷黑体体验版,© HuXiaoBo 2016) — 364044B(18 分片 woff2;项目语料频次桶 + latin/标点,扫描零缺字) — [source](https://www.zcool.com.cn/special/zcoolfonts)(获取通道:npm @fontpkg/zcool-ku-hei@3.12.0,已验真 name 表 ZCOOL_KuHei) — 2026-10-14
- **audio:woodblock** — CC BY-SA 4.0 / Krol111 — 23057B (Ogg)，已核对原件 SHA-1。 [录音](https://commons.wikimedia.org/wiki/File:Blok_music.ogg) · [授权](https://creativecommons.org/licenses/by-sa/4.0/)
- **audio:impact-wood-light-000 / 001 / 002** — Kenney，[Impact Sounds 1.0](https://kenney.nl/assets/impact-sounds)，包内 `Audio/impactWood_light_000.ogg`、`impactWood_light_001.ogg`、`impactWood_light_002.ogg`。已核对包内 License.txt 的 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 授权。[Tap Tavern 的 Brainwave 署名](https://taptavern.app/credits)列出三条。骰签分别取原速单声道、调响度、裁尾渐隐并转码为 `playback/` 下的同名文件。[配方](../../src/app/fx/sound-clips.ts)
- **audio:impact-wood-medium-000 / 002 / 003** — Kenney，[Impact Sounds 1.0](https://kenney.nl/assets/impact-sounds)。原包 `Audio/` 中的 `impactWood_medium_000.ogg`、`impactWood_medium_002.ogg`、`impactWood_medium_003.ogg` 和 License.txt 已核对。[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。[Closed Season 的 Impact/Wood 条目](https://www.closedseasongame.com/credits/)逐条列出。冲车撞门各取一次撞击，原速裁尾、渐隐、提亮 570 Hz 附近的撞击声、调响度并转成 `playback/` 下的同名单声道 Ogg。[制作记录](audio/README.md#冲车撞门)
- **audio:impact-plate-heavy-000** — Kenney，[Impact Sounds 1.0](https://kenney.nl/assets/impact-sounds)。已核对包内 `Audio/impactPlate_heavy_000.ogg` 与 License.txt 的 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 授权，署名可选。[LaneLords 的 Impact Sounds 清单](https://playlanelords.com/credits)列出同一文件。护盾格挡取开头一击，原速裁尾、渐隐、调响度并转成 `playback/` 下的同名单声道 Ogg。[制作记录](audio/README.md#护盾格挡)
- **audio:metal-hammer-hit-01** — Vehicle（Jan Schupke），[Fantasy Sound Effects (Tinysized SFX)](https://opengameart.org/content/fantasy-sound-effects-tinysized-sfx)。已核对[原包](https://opengameart.org/sites/default/files/tinysized.zip)中的 `sfx-cc0/metal-hammer-hit-01.wav` 与 `readme.txt` 的 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 授权，署名可选。[MilkyHonor 的录音清单](https://github.com/stmharry/MilkyHonor/blob/84b285e721d0ca14d5ca31bf8ad699d2cd5030c0/docs/sound-credits.md#L42-L46)列出同一文件。取开头一击转存为 Ogg，裁剪、配平、渐隐后制成半路杀出的交枪声。[制作记录](audio/README.md#半路杀出)
- **audio:chainmail1** — artisticdude，[RPG Sound Pack](https://opengameart.org/content/rpg-sound-pack)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。已核对[原包](https://opengameart.org/sites/default/files/rpg_sound_pack.zip)中的 `RPG Sound Pack/inventory/chainmail1.wav`。[SwordDuel](https://github.com/Gammja17/SwordDuel/blob/7a78dc3e8b8e62ae3346cffa5a1308ae1c18ce92/assets/CREDITS.md#L51) 用于 `armor_1.ogg`。取开头一段转存为 Ogg，裁剪、调响度和渐隐后用于布防。[制作记录](audio/README.md#布防立盾与净化灭火)
- **audio:splash-13** — rubberduck，[40 CC0 water / splash / slime SFX](https://opengameart.org/content/40-cc0-water-splash-slime-sfx)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。已核对[原包](https://opengameart.org/sites/default/files/water-splash-slime-sfx.zip)根目录的 `splash_13.ogg`。[Birodalmak](https://github.com/lospolosadwords-dev/birodalmak/blob/5757369a63445c1d71b82f850243d2dbe8ea6e0b/assets/AUDIO_CREDITS.md#L216) 用于 `sfx/row_4.mp3`。取第一阵水花，裁剪、调响度和渐隐后转成单声道 Ogg，用于净化。[制作记录](audio/README.md#布防立盾与净化灭火)
- **audio:dice-land（旧版试听）** — 裁剪 `audio:woodblock` 的首记木击，成品 `playback/woodblock-hit.ogg` 沿用 CC BY-SA 4.0。[制作记录](audio/README.md#骰签落定)
- **audio:wood-misc-01 / wood-falling-02 / wood-falling-04** — rubberduck，[100 CC0 metal and wood SFX](https://opengameart.org/content/100-cc0-metal-and-wood-sfx)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。[The Specimen](https://github.com/alexjercan/the-specimen-bevy/blob/1d65b5fdc0fce37f021455d4951cea4208ae28c0/art/sounds/README.md#L163-L181) 使用 `wood_misc_01.ogg`，[Top Down Dungeon](https://github.com/Peter-SoftwareDev/Top_Down_VideoGame_1/blob/fba9c0bd4ff47ee80be27f9c9adce80102b0de3e/assets/audio/CREDITS.md#L116-L117) 使用 `wood_falling_02.ogg`、`wood_falling_04.ogg`。城防升级各取原包中的连续两记木响，原速裁剪、调响度、渐隐并转码为 `playback/` 下的同名文件。[制作记录](audio/README.md#城防升级和城池受击)
- **audio:property-upgrade（旧版试听）** — 取 RutgerMuller 的 `audio:wood-latch` 两段扣合声，滤波、错开并放慢第二记。成品 `playback/property-upgrade.ogg`。[生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:victory-drum** — 裁剪 sgossner 的 `audio:bass-drum`，调整响度与余声。对局版 `playback/victory-drum.ogg` 用均衡突出鼓皮击打声，旧版 `playback/victory-drum-original.ogg` 保留均衡前的同一段录音。[锣鼓对照](audio/README.md#倒旗锣声和终局单鼓)
- **audio:coins-shake** — Public domain / ezwa (pdsounds.org) — 93992B (ogg) — [source](https://commons.wikimedia.org/wiki/File:Shaking_coins_in_palm.ogg) — 2026-08-07
- **audio:gong-long** — CC0 / stephan — 33725B (ogg;Commons 原件 149KB 已按 50KB 预算裁剪) — [source](https://commons.wikimedia.org/wiki/File:Gong55.ogg) — 2026-08-07
- **audio:coin** — Public domain / ezwa (pdsounds.org) — 42577B (Ogg)，已核对原件 SHA-1。 [录音](https://commons.wikimedia.org/wiki/File:Coin_dropped_on_wooden_floor.ogg)
- **audio:item-coins-01 / 03 / 04** — rubberduck，[80 CC0 RPG SFX](https://opengameart.org/content/80-cc0-rpg-sfx)。作者页标明 [CC0](https://creativecommons.org/publicdomain/zero/1.0/)，已核对原包中的 `item_coins_01.ogg`、`item_coins_03.ogg`、`item_coins_04.ogg` 和 [LaneLords 的文件清单](https://playlanelords.com/credits)。归账取各条开头的一次落币，按原速裁剪、调响度、渐隐并转码为 `playback/` 中的同名文件。[制作记录](audio/README.md#银两与纸声的制作和试听)
- **audio:handle-coins / handle-coins-2** — Kenney Vleugels，[RPG Audio](https://kenney.nl/assets/rpg-audio)。已核对包内 `Audio/handleCoins.ogg`、`Audio/handleCoins2.ogg`、License.txt 的 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 授权和 [LaneLords 的文件清单](https://playlanelords.com/credits)。交接取各条的掌心轻碰，按原速裁剪、调响度、渐隐并转码为 `playback/` 中的同名文件。[制作记录](audio/README.md#银两与纸声的制作和试听)
- **audio:cash-arrival（旧版试听）** — 裁剪、移调 ezwa 的 `audio:coin`，叠加 Krol111 的 `audio:woodblock`，制成铜钱落木和轻弹。成品 `playback/coin-drop.ogg` 沿用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)。 [生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:cash-transfer（旧版试听）** — 放慢 ezwa 的 `audio:coins-shake`，叠加同一作者的 `audio:coin`。成品 `playback/cash-transfer.ogg`。[生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:property-purchase** — 预混 `audio:stamp-seal` 和 `audio:coins-shake`，成品 `playback/property-purchase.ogg`。2026-11-26。 [生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:pay** — 放慢、滤波并叠加 ezwa 的 `audio:coins-shake` 和 Maraboop 的 `audio:flag-flaps`，用布料摩擦收尾。成品 `playback/pay.ogg`。 [生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:spell-fire-05 / spell-fire-06** — rubberduck，[80 CC0 RPG SFX](https://opengameart.org/content/80-cc0-rpg-sfx)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。[原包](https://opengameart.org/sites/default/files/80-CC0-RPG-SFX_0.zip)根目录的 `spell_fire_05.ogg`、`spell_fire_06.ogg` 已与 [LaneLords 文件清单](https://playlanelords.com/credits)核对。火烧连营取 05 中段的持续掠火，火攻取 06 开头的引燃和爆燃，原速裁剪、调响度、淡入淡出并转成 `playback/` 下的同名单声道 Ogg。[制作记录](audio/README.md#火烧连营)
- **audio:swish-9** — [artisticdude · Swishes Sound Pack](https://opengameart.org/content/swishes-sound-pack)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。[原包](https://opengameart.org/sites/default/files/swishes.zip)内的 `swishes/swish-9.wav` 与 [LaneLords 文件清单](https://playlanelords.com/credits)中的 `swishes/swish-9.flac` 对应。原片转为 Ogg，截取一次破空声用于[投石飞行](audio/README.md#投石破空和冲车推进)。
- **audio:wood-squeak-01** — rubberduck，[100 CC0 metal and wood SFX](https://opengameart.org/content/100-cc0-metal-and-wood-sfx)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。[原包](https://opengameart.org/sites/default/files/100-CC0-wood-metal-SFX.zip)中的 `wood_squeak_01.ogg` 见 [The Specimen 的藏身音效](https://github.com/alexjercan/the-specimen-bevy/blob/1d65b5fdc0fce37f021455d4951cea4208ae28c0/art/sounds/README.md#L163-L181)。取一段木架受力声，裁剪、调响度并淡入淡出，用于[冲车推进](audio/README.md#投石破空和冲车推进)。
- **audio:wood-hammer-01** — rubberduck，[100 CC0 metal and wood SFX](https://opengameart.org/content/100-cc0-metal-and-wood-sfx)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。[原包](https://opengameart.org/sites/default/files/100-CC0-wood-metal-SFX.zip)的 `wood_hammer_01.ogg` 见 [LaneLords 文件清单](https://playlanelords.com/credits)。修缮取单记木锤，[原速裁剪、配平和渐隐](audio/README.md#修缮合砖与增援入城)。
- **audio:item-gem-01** — rubberduck，[80 CC0 RPG SFX](https://opengameart.org/content/80-cc0-rpg-sfx) [原包](https://opengameart.org/sites/default/files/80-CC0-RPG-SFX_0.zip)中的 `item_gem_01.ogg`，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。[Birodalmak](https://github.com/lospolosadwords-dev/birodalmak/blob/5757369a63445c1d71b82f850243d2dbe8ea6e0b/assets/AUDIO_CREDITS.md#L171-L173) 用作 `faith_1.mp3`。取开头的短碰用于[玉佩易手](audio/README.md#玉佩易手与斩袋断粮)。
- **audio:swish-11** — [artisticdude · Swishes Sound Pack](https://opengameart.org/content/swishes-sound-pack)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。[原包](https://opengameart.org/sites/default/files/swishes.zip)内的 `swishes/swish-11.wav` 与 [Birodalmak 原包记录](https://github.com/lospolosadwords-dev/birodalmak/blob/5757369a63445c1d71b82f850243d2dbe8ea6e0b/assets/AUDIO_CREDITS.md#L44)相符，该游戏[用作箭声](https://github.com/lospolosadwords-dev/birodalmak/blob/5757369a63445c1d71b82f850243d2dbe8ea6e0b/assets/AUDIO_CREDITS.md#L138-L140)。本作用于[急行令](audio/README.md#令箭与回旋落印)。
- **audio:stone-scratch** — [Bini_trns · Stone scratching over rock (close up), H6.wav](https://freesound.org/people/Bini_trns/sounds/354094/)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。保留 [Freesound 预览 `354094_6544544-lq.ogg`](https://cdn.freesound.org/previews/354/354094_6544544-lq.ogg)。[BattleOfGods](https://github.com/nootsquared/BattleOfGods/blob/62a24b06281fd88cebadae9aea3328848b4f7f8d/Art/map/out/credits_sound.txt#L30) 与 [REI: Chapter Zero](https://github.com/V1R3S/rei-chapter-zero/blob/c8458f7a84085bf1aeb4012441a53cc3afc32ea1/docs/asset-links.md#L74) 均登记同一录音。取砂岩相擦的一划用于[临阵磨枪](audio/README.md#临阵磨枪)。
- **audio:fabric-rip** — fotoshop，[Fabric Rip.wav](https://freesound.org/people/fotoshop/sounds/93346/)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。保留作者撕开旧 T 恤的 [Freesound 预览 `93346_428447-lq.ogg`](https://cdn.freesound.org/previews/93/93346_428447-lq.ogg)。[Fathomlight](https://github.com/colinhill88-hub/fathomlight/blob/985cfb15db2894d9d135f46e26002f5267398bc4/public/audio/CREDITS.md#L38) 用作 `rip-3.mp3`。取第一次布裂用于[斩袋断粮](audio/README.md#玉佩易手与斩袋断粮)。
- **audio:waving-flag** — AlaskaRobotics，[waving flag](https://freesound.org/people/AlaskaRobotics/sounds/221090/)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，署名可选。保留作者用牛仔布模拟旗响的 [Freesound 预览 `221090_1282865-lq.ogg`](https://cdn.freesound.org/previews/221/221090_1282865-lq.ogg)。[Majic Realm 署名](https://jackedupgaming.com/credits)列为降落伞布响。增援取单次拍动，[原速裁剪、配平和渐隐](audio/README.md#修缮合砖与增援入城)。
- **audio:stones-01 / 02 / 03** — rubberduck，[80 CC0 RPG SFX](https://opengameart.org/content/80-cc0-rpg-sfx)，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。已核对原包中的 `stones_01.ogg`、`stones_02.ogg`、`stones_03.ogg` 和 [LaneLords 文件清单](https://playlanelords.com/credits)。城池受击各取一记短碰，原速裁剪、调响度、渐隐并转码为 `playback/` 下的同名文件。[制作记录](audio/README.md#城防升级和城池受击)
- **audio:city-hit（旧版试听）** — 裁剪 CamoMano 的 `audio:stone-impact`，低通滤波后渐隐。成品 `playback/city-hit.ogg`。[生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:city-breach / audio:city-conquest** — 破防用 `audio:stone-crash` 配 `audio:bass-drum`。攻陷混合 `audio:wood-latch`、`audio:gate-splinter` 和 `audio:bass-drum`，再接 Maraboop 的 `audio:flag-flaps` 开头两次拍动，放慢、滤去低频风声并渐隐。成品 `playback/city-conquest.ogg`。[展旗制作](audio/README.md#应答与攻陷)
- **audio:card-slide-5 / card-slide-7 / card-fan-1** — Kenney Vleugels，[Casino Audio 1.1](https://kenney.nl/assets/casino-audio)。包内 `Audio/card-slide-5.ogg`、`Audio/card-slide-7.ogg`、`Audio/card-fan-1.ogg` 和 License.txt 已核对，授权为 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。[Tap Tavern · Card Table](https://taptavern.app/assets/cards-audio/CREDITS.txt) 分别用于 `sfx-slide-3`、`sfx-slide-4`、`sfx-fan`。锦囊入手取各条的一次纸擦，按原速裁剪、调响度、渐隐并转码为 `playback/` 中的同名文件。[制作记录](audio/README.md#锦囊入手)
- **audio:jinnang-draw（旧版试听）** — 取 leoanderson67 的 `audio:scroll-unroll`，叠加原速纸响和放慢的纸擦。成品 `playback/jinnang-draw.ogg`。 [生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:jinnang-countered / audio:jinnang-restored** — 以金属搭扣和颂钵录音混出铜扣与上行回声。 [生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:drum** — CC0 / Iwan Sounds and DIY — 30454B (ogg) — 早期批量入库,来源仅 manifest 授权/作者记录(无单独 URL) — 2026-08-07。已退役（#1639 改用项目合成的单鼓）。
- **audio:guqin** — CC BY-SA 3.0 / Charlie Huang（Charles R Tsua）演奏《醉渔唱晚》。入库时裁取录音前 4 秒。2026-12-11 退役。 [原始录音](https://commons.wikimedia.org/wiki/File:Guqin-Zuiyu_Changwan.ogg) · [授权](https://creativecommons.org/licenses/by-sa/3.0/)
- **audio:treasure-pluck / audio:treasure-muted-pluck** — 取 `audio:guqin` 的两处拨弦，成品沿用 CC BY-SA 3.0。已退役。探宝成功使用石印，窃得珍宝由画面和战报提示。
- **audio:ledger-close** — 预混 `audio:scroll-unroll`、`audio:stamp-seal` 和 `audio:wood-latch`，取纸面与低沉接触声。 [生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:skill-learned** — 以 `audio:scroll-unroll` 接 `audio:guqin` 的短弦。成品沿用 CC BY-SA 3.0。已退役。习得技能由画面和战报提示。
- **audio:victory** — CC0 / Wikimedia Commons — 52218B (ogg) — 早期批量入库,来源仅 manifest 授权/作者记录(无单独 URL) — 2026-08-07。已退役（#1639 改用与起兵同源的主题）。
- **audio:game-start / audio:victory-theme** — 从 `audio:horn-note` 裁取有自然起音的圆号短音，终局预混 `audio:stamp-seal`。 [生成脚本](../../../../scripts/build-sound-clips.ts)
- **texture:xishan-qingyuan** — Public domain / 夏圭(Xia Gui,南宋) — 195018B (2880×311, image/webp;Commons 全卷扫描 24557×1210 中段裁带,纵向弃顶部印区、横向避开水印印 → webp q80) — [source](https://commons.wikimedia.org/wiki/File%3A%E6%BA%AA%E5%B1%B1%E6%B8%85%E8%BF%9C%E5%9B%BE.jpg) — 2026-08-30 ⚠️ 已退役(2026-10-14 #516:玄墨鎏金方向古画横带下架,深色素材接位;文件已删,条目留档)
- **texture:zhulin** — noname(开源三国杀)内置素材,源头为三国杀官方原画(游卡桌游);本项目仅限学习与朋友间娱乐,不商用 / noname 项目(libccy/noname)打包;原画游卡桌游 — 40156B (1000×600, webp) — [source](https://cdn.jsdelivr.net/gh/libccy/noname@master/image/background/zhulin_bg.jpg) — 2026-10-14 ⚠️ review_required
- **texture:lanting** — noname(开源三国杀)内置素材,源头为三国杀官方原画(游卡桌游);本项目仅限学习与朋友间娱乐,不商用 / noname 项目(libccy/noname)打包;原画游卡桌游 — 204908B (1360×768, webp) — [source](https://cdn.jsdelivr.net/gh/libccy/noname@master/image/background/lanting_bg.jpg) — 2026-10-14 ⚠️ 已退役(2026-10-31 #886 死资产退役:#843 平复帖换血后消费点归零;文件已删,条目留档)
- **audio:tile-clack** — CC0 / poenia (Freesound) — 7521B (ogg;「Domino_sfx_moveTile」lq 预览) — [source](https://freesound.org/s/745028/) — 2026-10-14 ⚠️ 已退役(2026-10-20 #638 拼点签面单通道收口:拼点双印整线退役,骨牌叩无消费者;文件已删,条目留档)
- **audio:coins-box** — CC0 / 5thWall (Freesound) — 49874B (ogg;「coins_into_box.wav」lq 预览) — [source](https://freesound.org/s/190945/) — 2026-10-14
- **audio:rain** — CC0 / Opticreep (Freesound) — 43259B (ogg;「Rain (Field Recording)」lq 预览) — [source](https://freesound.org/s/320520/) — 2026-10-14。已退役（出局仪式收口为倒旗锣声和撒币声）。
- **audio:bankruptcy-ceremony** — 裁剪 stephan 的 `audio:gong-long`，渐隐收尾。对局版 `playback/gong-long.ogg` 用均衡突出敲锣的金属泛音，旧版 `playback/gong-long-original.ogg` 保留均衡前的同一段录音。撒币用 5thWall 的 `audio:coins-box`，裁剪、放慢并滤波。[锣鼓对照](audio/README.md#倒旗锣声和终局单鼓)
- **treasure:edict** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art(藏品 Imperial Decree,清 1806,金;acc. 06.1025) — 84616B (500×454, webp) — [source](https://www.metmuseum.org/art/collection/search/61012) — 2026-10-31
- **treasure:seal** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art(藏品 Seal,清 18 世纪,田黄型冻石兽钮印;acc. 2015.500.6.17) — 10006B (375×375, WebP) · [方裁原型](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/art/seal-photo.webp) — [source](https://www.metmuseum.org/art/collection/search/39853) — 2026-10-31
- **treasure:lychee-photo-retired** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art(藏品 Box with lychees,明 16 世纪,剔红荔枝纹漆盒;acc. 2015.500.1.46a, b) — 11896B (500×375, webp) — [source](https://www.metmuseum.org/art/collection/search/40232) — 2026-10-31 ⚠️ 已退役（#1533 替换旧图）
- **treasure:hu** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art(藏品 Ritual grain serving vessel (Dou),战国 5 世纪 BCE,青铜盛粮器;acc. 16.89a, b) — 12148B (500×375, webp) — [source](https://www.metmuseum.org/art/collection/search/49495) — 2026-10-31
- **treasure:hat-photo-retired** — CC BY-SA 4.0 / Elekes Andor — 48112B (500×375, webp) — [source](https://commons.wikimedia.org/wiki/File%3ABamboo_hat_(blue)_-_Indonesia%2C_2012_(2).JPG) — 2026-10-15 ⚠️ 已退役（#1533 替换旧图）
- **treasure:qingnang** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art(藏品《大慈大悲救苦观世音菩萨》木刻印画,五代 947 敦煌;acc. CP5;弃左侧校色条) — 20414B (337×500, webp) — [source](https://www.metmuseum.org/art/collection/search/63182) — 2026-10-31
- **audio:duel-clash** — CC0 / hollandm (Freesound) — 7148B (ogg;「Woodblock-hard.wav」lq 预览) — [source](https://freesound.org/s/692818/) — 2026-10-29。已退役（拼点声音集中在签面落定和判词）。
- **audio:verdict-chime** — CC0 / R0teroktober (Freesound) — 33139B (Ogg)，已退役。 [录音](https://freesound.org/s/851382/)
- **audio:verdict-chime-neutral / audio:verdict-chime-win / audio:verdict-chime-lose** — 从 `audio:singing-bowl` 剪出单音、上行双音和下行双音，叠加 Krol111 的 `audio:woodblock` 并配平响度。成品沿用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)。[生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:halt-horn** — CC0 / nanoPlink (Freesound) — 39135B (ogg;「hunting-horn-bass.wav」lq 预览) — [source](https://freesound.org/s/148645/) — 2026-10-29。已退役（#1633 改用项目合成的短木闩）。
- **texture:pingfutie** — Public domain / Lu Ji — 287244B (1920×909, webp) — [source](https://commons.wikimedia.org/wiki/File%3A%E5%B9%B3%E5%A4%8D%E5%B8%96.png) — 2026-10-31 ⚠️ 已退役（2026-11-20 #1527 首页 B 案改用沙盘画，文件下架并保留来源记录）
- **texture:gongxian-shanshui** — Public domain / 龚贤(Gong Xian,清) — 149756B (2880×359, webp;Commons 全卷扫描 35195×1987 中段裁带 x8700-24300,弃左题跋尾、纵向弃底部印区 → webp q80) — [source](https://commons.wikimedia.org/wiki/File%3A%E9%BE%9A%E8%B4%A4%E5%B1%B1%E6%B0%B4%E5%9B%BE%E5%8D%B7.jpg) — 2026-10-31。已退役（2026-12-26，界面已无显示位置，移除空闲预热）。
- **texture:home-sand-table** — 项目生成素材，随本项目使用 / ImageGen（#1412 首页沙盘原型） — 124576B (1280×853, WebP 原样入库) — 2026-11-20 — [原图](https://github.com/openaddr/dafung-web/blob/28c50ecb58c46d012fa2f5afe7603e2678371100/docs/design/ui-reference/prototype-1408-1412/art/sand-table.webp) · [生成提示词](https://github.com/openaddr/dafung-web/blob/28c50ecb58c46d012fa2f5afe7603e2678371100/docs/design/ui-reference/prototype-1408-1412/README.md#imagegen-提示词)
- **jinnang:delay** — 项目生成素材，随本项目使用 / ImageGen — 50130B (420×300, WebP 原样入库) — 2026-11-20 — [原图](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/art/a-delay.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/README.md#样张来源)。已退役（2026-12-26，#1736 改用 v27-delay）。
- **jinnang:jade** — 项目生成素材，随本项目使用 / ImageGen — 27772B (420×300, WebP 原样入库) — 2026-11-20 — [原图](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/art/a-jade.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/README.md#样张来源)。已退役（2026-12-26，#1736 改用 v27-steal）。
- **jinnang:fire** — 项目生成素材，随本项目使用 / ImageGen — 29808B (480×336, WebP 原样入库) — 2026-11-20 — [原图](https://github.com/openaddr/dafung-web/blob/28c50ecb58c46d012fa2f5afe7603e2678371100/docs/design/ui-reference/prototype-1408-1412/art/paint-1.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/28c50ecb58c46d012fa2f5afe7603e2678371100/docs/design/ui-reference/prototype-1408-1412/README.md#imagegen-提示词)。已退役（2026-12-26，#1736 改用 V27 共用图集）。
- **jinnang:counter** — 项目生成素材，随本项目使用 / ImageGen — 36874B (420×300, WebP 原样入库) — 2026-11-20 — [原图](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/art/a-counter.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/README.md#样张来源)
- **jinnang:ambush** — 项目生成素材，随本项目使用 / ImageGen — 41072B (420×300, WebP 原样入库) — 2026-11-20 — [原图](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/art/a-ambush.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/jinnang/README.md#样张来源)。已退役（2026-12-26，#1736 改用 v27-ambush）。
- **treasure:hat** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 27850B (384×384, WebP) — 2026-11-20 — [来源](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/art/hat.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/README.md)
- **treasure:hubing** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 28692B (384×384, WebP) — 2026-11-20 — [来源](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/art/hubing.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/README.md)
- **treasure:suanchou** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 15762B (384×384, WebP) — 2026-11-20 — [来源](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/art/suanchou.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/README.md)
- **treasure:qingmei** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 15018B (384×384, WebP) — 2026-11-20 — [来源](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/art/qingmei.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/952817c1049e010b269b5876eca864c5ca6e0bca/docs/design/ui-reference/prototype-1409-1411/treasures/README.md)
- **treasure:lychee** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 13086B (384×384, WebP) — 2026-11-20 — [产物](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/public/assets/treasures/treasure-lychee.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/docs/design/珍宝画心来源.md#新静物)
- **treasure:zhuojiu** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 12330B (384×384, WebP) — 2026-11-20 — [产物](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/public/assets/treasures/treasure-zhuojiu.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/docs/design/珍宝画心来源.md#新静物)
- **treasure:pushan** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 16878B (384×384, WebP) — 2026-11-20 — [产物](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/public/assets/treasures/treasure-pushan.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/docs/design/珍宝画心来源.md#新静物)
- **treasure:shimo** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 19562B (384×384, WebP) — 2026-11-20 — [产物](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/public/assets/treasures/treasure-shimo.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/docs/design/珍宝画心来源.md#新静物)
- **treasure:suoyi** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 32672B (384×384, WebP) — 2026-11-20 — [产物](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/public/assets/treasures/treasure-suoyi.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/docs/design/珍宝画心来源.md#新静物)
- **treasure:liangce** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 21956B (384×384, WebP) — 2026-11-20 — [产物](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/public/assets/treasures/treasure-liangce.webp) · [生成记录](https://github.com/openaddr/dafung-web/blob/442eae0958a72a8148fb67610c508f4f82618933/docs/design/珍宝画心来源.md#新静物)
- **treasure:doudai** — CC BY 2.5 / Katorisi — 83212B (460×545, WebP) — 2026-11-07 — [来源](https://commons.wikimedia.org/wiki/File:Hemp-sack%2C_Asabukuro%2C_Japan.jpg) · [许可原文](https://creativecommons.org/licenses/by/2.5/) · 仓内 WebP 采用裁切及绢底取景
- **treasure:duanxian** — 原入库记录为 The Met 开放获取，馆藏号待核 / The Metropolitan Museum of Art（原入库记录） — 4802B (314×420, WebP) — 2026-11-07 — [来源](https://github.com/openaddr/dafung-web/pull/1172) ⚠️ review_required
- **audio:reconnect-failure / audio:reaction-tick** — 裁剪并移调 that_Finn 的 `audio:ceramic-tap`。重连用下行双音。倒计时用同一片段先轻后重连叩两次，合为 `playback/reaction-tick.ogg`。[末段双叩](audio/README.md#应答与攻陷)
- **audio:reaction-open** — 开窗单叩用 that_Finn 的 `audio:ceramic-tap` 叠加 Krol111 的 `audio:woodblock`，裁剪、移调并滤波。成品 `playback/reaction-open.ogg` 沿用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)。[生成脚本](../../../../scripts/build-sound-clips.ts)
- **audio:stone-impact** — CC0 / CamoMano (Freesound) — 6814B (ogg;「Stone hit」lq 预览) — [source](https://freesound.org/s/431019/) — 2026-11-26
- **audio:stone-crash** — CC0 / discofield (Freesound) — 23547B (ogg;「Stone crash」lq 预览) — [source](https://freesound.org/s/711657/) — 2026-11-26
- **audio:gate-splinter** — CC0 / loganzsound (Freesound) — 32141B (ogg;「wood_tear」lq 预览) — [source](https://freesound.org/s/774268/) — 2026-11-26
- **audio:flag-flaps** — CC0 / Maraboop (Freesound) — 52697B (ogg;「Cloth flaps」lq 预览) — [source](https://freesound.org/s/844390/) — 2026-11-26
- **audio:wood-slide** — CC0 / Rudmer_Rotteveel (Freesound) — 59439B (ogg;「Sliding_Wooden_Cabinet_Door_2 (of 2)」lq 预览) — [source](https://freesound.org/s/364103/) — 2026-11-26。已退役（行军起步留白）。
- **audio:wood-latch** — CC0 / RutgerMuller (Freesound) — 9094B (ogg;「Door Handle Wood Clack.aif」lq 预览) — [source](https://freesound.org/s/104019/) — 2026-11-26
- **audio:metal-clasp** — CC0 / _sinny_ (Freesound) — 5907B (ogg;「small metal clasp (open, close, switching)」lq 预览) — [source](https://freesound.org/s/822397/) — 2026-11-26
- **audio:armor-buckle** — CC0 / IndigoRay (Freesound) — 11244B (ogg;「Belt Buckle」lq 预览) — [source](https://freesound.org/s/331719/) — 2026-11-26。已退役（2026-12-26，#1823 移除使用这段录音的混音，试听目录也未使用）。
- **audio:bass-drum** — CC0 / sgossner (Freesound) — 48362B (ogg;「Bass drum (bdrum_ff_1.wav)」lq 预览) — [source](https://freesound.org/s/375259/) — 2026-11-26
- **audio:ceramic-tap** — CC0 / that_Finn (Freesound) — 10152B (ogg;「Light ceramic cling」lq 预览) — [source](https://freesound.org/s/706536/) — 2026-11-26
- **audio:horn-note** — CC0 / sgossner (Freesound) — 68771B (ogg;「F Horn - sustain - C4 (MOHorn_sus_C3_v2_1.wav)」lq 预览) — [source](https://freesound.org/s/373255/) — 2026-11-26
- **audio:singing-bowl** — CC0 / inoshirodesign (Freesound) — 55161B (ogg;「singing bowl strike sound」lq 预览) — [source](https://freesound.org/s/271370/) — 2026-11-26

- **texture:match-board-v27** — 项目原型素材，随本项目使用 / 对局 UI V27 的沙盘地形 — 20152B (1180×590，WebP 原字节) — 2026-11-29 · [入库图](textures/match-board-v27.webp) · [原型定位](textures/README.md#v27-对局素材)
- **texture:match-table-v27** — 项目原型素材，随本项目使用 / 对局 UI V27 的案几木纹 — 12572B (530×707，WebP 原字节) — 2026-11-29 · [入库图](textures/match-table-v27.webp) · [原型定位](textures/README.md#v27-对局素材)
- **texture:match-cities-v27** — 项目原型素材，随本项目使用 / 对局 UI V27 的四档城楼 — 139280B (480×352，WebP 原字节) — 2026-11-29 · 已退役（保留名城裁片）
- **texture:match-cities-three** — 项目素材，随本项目使用 / ImageGen 单门楼、双楼城关与 V27 名城原图 — 89362B (720×176，WebP 无损) — 2026-12-23 · [入库图](textures/match-cities-three.webp) · [制作方法](textures/README.md#三档城楼)
- **texture:match-cities-roof-v27** — 项目原型素材，随本项目使用 / 对局 UI V27 的四张屋顶蒙版，Alpha 原像素无损拼合 — 2140B (480×352，WebP) — 2026-11-29 · 已退役（保留名城裁片）
- **texture:match-cities-roof-three** — 项目素材，随本项目使用 / 县城和郡城依瓦面轮廓制蒙版，名城沿用 V27 原蒙版 — 926B (720×176，WebP 无损) — 2026-12-23 · [入库图](textures/match-cities-roof-three.webp) · [制作方法](textures/README.md#三档城楼)


- **jinnang:v27-card-art-atlas** — 项目原型素材，随本项目使用 / V27 卡牌画心图集 — 563640B（原型第 343 行的六格画心，原像素无损重封装） — [入库图](jinnang/v27-card-art-atlas.webp) · [原型定位](textures/README.md#v27-对局素材)
- **jinnang:v27-ambush** — 项目原型素材，随本项目使用 / V27 半路杀出 — 5052B（WebP 原字节，原型第 1171 行） — [入库图](jinnang/v27-ambush.webp) · [原型定位](textures/README.md#v27-对局素材)
- **jinnang:v27-delay** — 项目原型素材，随本项目使用 / V27 缓兵之计 — 6192B（WebP 原字节，原型第 1173 行） — [入库图](jinnang/v27-delay.webp) · [原型定位](textures/README.md#v27-对局素材)
- **jinnang:v27-steal** — 项目原型素材，随本项目使用 / V27 窃玉偷香 — 2910B（WebP 原字节，原型第 1174 行） — [入库图](jinnang/v27-steal.webp) · [原型定位](textures/README.md#v27-对局素材)
- **jinnang:v27-imperial** — 项目原型素材，随本项目使用 / V27 挟天子以令诸侯 — 5002B（WebP 原字节，原型第 1175 行） — [入库图](jinnang/v27-imperial.webp) · [原型定位](textures/README.md#v27-对局素材)

- **treasure:v27-duanxian** — 原入库记录为 The Met 开放获取，馆藏号待核 / The Metropolitan Museum of Art（原入库记录） — 638B（94×126，V27 原型第 1159 行 WebP 原字节） — 断弦琴 · [入库图](treasures/v27-duanxian.webp) · [既有画稿](treasures/treasure-duanxian.webp) ⚠️ review_required
- **treasure:v27-qingnang** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art（藏品《大慈大悲救苦观世音菩萨》木刻印画，五代 947 敦煌，acc. CP5，弃左侧校色条） — 1020B（85×126，V27 原型第 1160 行 WebP 原字节） — 青囊书残卷 · [入库图](treasures/v27-qingnang.webp) · [既有画稿](treasures/treasure-qingnang.webp)
- **treasure:v27-hat** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 1498B（126×126，V27 原型第 1161 行 WebP 原字节） — 草帽 · [入库图](treasures/v27-hat.webp) · [既有画稿](treasures/treasure-hat.webp)
- **treasure:v27-hubing** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 1722B（126×126，V27 原型第 1162 行 WebP 原字节） — 胡饼 · [入库图](treasures/v27-hubing.webp) · [既有画稿](treasures/treasure-hubing.webp)
- **treasure:v27-suoyi** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 2594B（126×126，V27 原型第 1163 行 WebP 原字节） — 蓑衣 · [入库图](treasures/v27-suoyi.webp) · [既有画稿](treasures/treasure-suoyi.webp)
- **treasure:v27-edict** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art（藏品 Imperial Decree，清 1806，金，acc. 06.1025） — 4802B（139×126，V27 原型第 1164 行 WebP 原字节） — 带血的诏书 · [入库图](treasures/v27-edict.webp) · [既有画稿](treasures/treasure-edict.webp)
- **treasure:v27-lychee** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 1274B（126×126，V27 原型第 1165 行 WebP 原字节） — 新鲜的荔枝 · [入库图](treasures/v27-lychee.webp) · [既有画稿](treasures/treasure-lychee.webp)
- **treasure:v27-liangce** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 1818B（126×126，V27 原型第 1166 行 WebP 原字节） — 粮册 · [入库图](treasures/v27-liangce.webp) · [既有画稿](treasures/treasure-liangce.webp)
- **treasure:v27-hu** — CC0 1.0 (Met Open Access) / The Metropolitan Museum of Art（藏品 Ritual grain serving vessel （Dou），战国 5 世纪 BCE，青铜盛粮器，acc. 16.89a， b） — 1540B（168×126，V27 原型第 1167 行 WebP 原字节） — 小斛 · [入库图](treasures/v27-hu.webp) · [既有画稿](treasures/treasure-hu.webp)
- **treasure:v27-suanchou** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 1096B（126×126，V27 原型第 1168 行 WebP 原字节） — 算筹 · [入库图](treasures/v27-suanchou.webp) · [既有画稿](treasures/treasure-suanchou.webp)
- **treasure:v27-pushan** — 项目生成素材，随本项目使用 / ImageGen（#1533 同底同光静物） — 1660B（126×126，V27 原型第 1169 行 WebP 原字节） — 蒲扇 · [入库图](treasures/v27-pushan.webp) · [既有画稿](treasures/treasure-pushan.webp)
- **treasure:v27-qingmei** — 项目生成素材，随本项目使用 / ImageGen（#1409 A 案样张） — 822B（126×126，V27 原型第 1170 行 WebP 原字节） — 青梅 · [入库图](treasures/v27-qingmei.webp) · [既有画稿](treasures/treasure-qingmei.webp)

- **audio:match-bgm** — 《天书奇谈》页游原版灵昌城配乐（本地归档），作者和授权待核 — 原曲 737593B，循环版 1297941B（MP3） — 2026-11-30 ⚠️ review_required · [原曲与制作方法](audio/README.md#灵昌城循环版) · [曲目文件](audio/music/match/match-bgm.mp3)
- **audio:home-bgm** — 《天书奇谈》页游登录加载界面配乐（scene1，本地归档），作者和授权待核 — 464480B（MP3，去除文件头填充） — 2026-11-30 ⚠️ review_required · [曲目文件](audio/music/home/home-bgm.mp3)
- **audio:room-bgm** — 《天书奇谈》页游通用城镇配乐（scene2，本地归档），作者和授权待核 — 512545B（MP3，去除文件头填充） — 2026-11-30 ⚠️ review_required · [曲目文件](audio/music/room/room-bgm.mp3)

## 月下密探与右翼山水

2026-12-27 采用本项目对局高保真稿的两张独立原画。由 OpenAI ImageGen 生成 1254×1254 PNG，随本项目使用。用 cwebp 1.5.0 等比缩放转码，保留完整构图。牌名、分类和描边由牌框绘制。

- **jinnang:scout**（军情密探）— [画心](jinnang/scout.webp)，420×420 WebP，42178 B，质量 90。替换原 V27 图集里的骑手，图集仍供其他牌使用。

```text
Use case: illustration-story. Create ONE premium, full bleed square illustration for the small tactics card 军情密探 (military espionage), in a historical Three Kingdoms ink-and-mineral-pigment Chinese board game. It must read clearly as a tiny 55px icon, so plan graphic light/dark masses and a single very recognizable silhouette. Medium close-up side/back view of an anonymous Eastern Han intelligence scout in a dark teal cloth head wrap with tied tails and dark teal cloth tunic, leaning over a stone battlement, tense angular adult male Chinese face in profile gazing to the right. He occupies the LEFT half. He discreetly clutches a very visible small ivory bamboo slip message bundle with a vermilion cord in the warm light at bottom center. Beyond his profile on the RIGHT a distant gabled Chinese watchtower and a lone triangular red enemy pennant cut crisply against a huge pale moon in the misty turquoise night. His gaze and the distant fort strongly communicate spying. Bold triangular composition, upper left a patch of plain deep shadow for the game's separate stamp. Style of traditional hand-painted Chinese historical storybook illustrations, realistic anatomy, subtle gouache and ink texture on silk, crisp dark brushwork, restricted palette of jade teal, gold cream and red, painterly. Keep strong value contrast and readable silhouettes, no busy detail. NO text, no writing of any kind, no seals, no frame, no watermark, no UI, no horses, no fantasy armor, no modern items. Square 1:1.
```

- **texture:hand-landscape**（右翼山水）— [底图](textures/hand-landscape.webp)，768×768 WebP，23526 B，质量 86。仅在锦囊页下部显露，读牌时淡化。

```text
Use case: stylized-concept. Asset type: a single dark landscape ink painting for a Three Kingdoms Chinese board game's carved lacquer side panel. Perfect SQUARE 1:1 image, full bleed, absolutely no UI or captions. Art direction: a fine ancient Chinese gold-on-black lacquer painting of remote mist-wrapped mountain ridges and a tiny gabled frontier fort in the far distance at dusk, one or two tiny triangular war flags. Traditional guohua ink washes, delicate weathered broken hints of antique bronze-gold brushwork, matte near-black tea-brown lacquer, restricted muted warm monochromatic. The emotional feel of contemporary high-end Chinese strategy game art. Composition is critical: upper 40% plain unbroken dark espresso negative space fading into the black sky. All landscape concentrated in LOWER half. A faded very small pale amber circular sun at 66% x, 51% y, above layered distant mountains, to the right of center. Golden mist on the water. A steep dark forested bank edged in gold to the lower-left, distant silhouettes of a small Han dynasty watch tower with flags atop a ridge at lower right, framed by a few ancient black pines sweeping in from the lower right. Bottom edge fades into dark. Keep it low contrast and moody enough for a secondary surface under cards. No text, seals, logos, picture frames, borders or characters. Not a poster, no lights or sparks, only the subtle elegance of black silk, ink and powdered gold.
```

## 城池与行军锦囊画心

2026-12-04 使用内置 OpenAI ImageGen 生成。以下画心共用风格提示，每条记录各自的画面提示。

```text
Standalone square edge-to-edge painterly illustration for a Chinese Three Kingdoms tabletop game card image panel. Traditional Chinese historical semi-realistic ink-and-gouache book illustration, weathered paper grain, subtle textured brush, muted antique ink, warm directional light, softly detailed distant background, expressive but grounded. Clear at very small mobile card size, put the main subject inside the central 65%, no thin distractions. Late Han / Three Kingdoms Chinese architecture, objects and costumes. Draw an original scene. No text, no titles, no glyphs, no panels or frames, no watermark, no photorealism, no gore.
```

- **jinnang:stone-shot**（投石）— 项目生成素材，随本项目使用。420×420 WebP，47682 B。[画心](jinnang/stone-shot.webp)
  A single ancient Chinese stone fortification fills the middle ground, with two rough round stones flying across from the left and a small puff of dry dust on the stonework. Clear silhouette of one stone in the center, quiet ochre and slate gray, no fire.
- **jinnang:ram**（冲车）— 项目生成素材，随本项目使用。420×420 WebP，51424 B。[画心](jinnang/ram.webp)
  A prominent timber ram on a wheeled frame approaches the closed doors of a Three Kingdoms city gate. Show a strong central silhouette of the ram and tall late Han tiled fortification in shallow perspective. Muted copper, ink-black wood, russet cloth.

- **jinnang:march-order**（急行令）— 项目生成素材，随本项目使用。420×420 WebP，46948 B。[画心](jinnang/march-order.webp)
  A galloping late Han dispatch rider in ochre traveling across a river valley. The horse seen diagonally forward, clearly silhouetted against hazy hills, with a small red dispatch pennant in the central frame. Dust and motion, no battle.

- **jinnang:fortify**（布防）— 项目生成素材，随本项目使用。420×420 WebP，36998 B。[画心](jinnang/fortify.webp)
  Inside a late Han gatehouse two guards securing a heavy wooden crossbar across a closed citadel gate. Centered geometric crossbar and old round bronze-studded shields, cool gray-green stone with subdued ivory daylight. Emphasize preparation, not impact.

- **jinnang:city-mend**（修缮）— 项目生成素材，随本项目使用。420×420 WebP，46692 B。[画心](jinnang/city-mend.webp)
  Close view of stone blocks being fitted into a damaged section of late Han city wall with simple wood scaffold and two tiny figures. The repaired crenellations are the main clear subject. Pale ochre plaster and stone against dark teal timber.
- **jinnang:reinforce**（增援）— 项目生成素材，随本项目使用。420×420 WebP，47246 B。[画心](jinnang/reinforce.webp)
  A small wagon bringing timber and masonry supplies to an arched late Han city gate, framed by the nearby road. One foreground wagon as a clear central silhouette and small warm orange standards. Muted gold and dusk-blue fortress stone.

- **jinnang:purify**（净化）— 项目生成素材，随本项目使用。420×420 WebP，40082 B。[画心](jinnang/purify.webp)
  Quiet Chinese fortified city after fresh rain, one distinct rooftop and watchtower seen through lifting wisps of mist, soft sun replacing a small trace of dark smoke. Cool pale jade and old gold; a feeling of clearing and relief, no symbols or human violence.

## 临阵磨枪画心

2026-12-10 使用内置 OpenAI ImageGen 生成。单名士兵在城门前磨枪，亮色枪尖与深色磨石取近景。

- **jinnang:sharpen-spear**（临阵磨枪）— 项目生成素材，随本项目使用。420×420 WebP，46936 B。[画心](jinnang/sharpen-spear.webp)

### 生成提示词

```text
Use case: historical-scene.
Asset type: standalone square edge-to-edge image panel for a Chinese Three Kingdoms game card, where the art will be seen at under 60 pixels wide.
Scene: outside a closed late Han Chinese city gate, one soldier in simple period lamellar armor crouches and sharpens his own long spear before battle. Foreground close-up of the soldier's hands, a single leaf-shaped iron spearhead, and the broad gray whetstone on a low block. The edge of the spearhead visibly rests on the top plane of the whetstone, with the attached wooden shaft clearly disappearing to the side. The soldier and the softly painted timber city gate behind him make the setting legible.
Composition: a crisp light metal silhouette over the dark whetstone, with both occupying the central half of the frame. Keep this point of contact readable as a small icon. Simplify secondary details into broad shapes. Square full-bleed illustration with the center unobstructed.
Style: traditional Chinese historical semi-realistic ink-and-gouache book illustration, weathered paper grain, subtle textured brush, muted antique ink, warm directional light, softly detailed distant background. Warm paper ochre, smoky slate, a little subdued russet, quiet preparation.
Constraints: no text, no titles, no glyphs, no stamps, no frames, no watermark, no other people, no sparks, no combat, no blood, no photorealism.
```

### 编辑提示词

```text
Use case: precise-object-edit.
Remove the small sign-like light marks from the wooden facing directly below the upper roof of the city gate in the upper-right corner. Replace those marks with a continuous, undecorated weathered timber board in the same muted brown. Keep the existing illustration, cropping, palette, soldier, hands, bright spearhead with shaft, dark flat whetstone and gate silhouette exactly as composed. The finished historical ink-and-gouache card art contains no lettering, glyphs, signs, seals, symbols, frames or added objects anywhere. Square and full bleed.
```

## 略胜一筹与寻宝画心

内置 OpenAI ImageGen 沿用既有项目牌面风格生成，转为 420×420 WebP，随本项目使用。

- **jinnang:roll-bonus**（略胜一筹）— 23362 B。汉末军帐中的一只手在象牙骰子旁添上竹筹，暖色灯光照着漆案。[画心](jinnang/roll-bonus.webp)
- **jinnang:seek-treasure**（寻宝）— 28250 B。探宝人提灯走进长满青苔的石室，发现漆匣中裹在布里的玉璧。[画心](jinnang/seek-treasure.webp)

## 过河拆桥画心

内置 OpenAI ImageGen 单独生成，转为 420×420 WebP（质量 84），随本项目使用。[生成提示词](#过河拆桥与三项技能的生成提示词)

- **jinnang:dismantle**（过河拆桥）— 47912 B。急流上的木桥从中折断，碎裂的桥板落入浪中。[画心](jinnang/dismantle.webp)

## 技能画心

项目素材由内置 OpenAI ImageGen 生成，随本项目使用。图集按格裁切，单独生成的画心保留全幅，均转为 288 × 288 WebP。每项技能按 ID 登记同一张画心。 [手册与画心工单 #1838](https://github.com/openaddr/dafung-web/issues/1838)

| 技能 | 取图位置 | 文件 | 字节 |
| --- | --- | --- | --- |
| 火攻 | 新增图集第一行第一格 | [huogong.webp](skills/huogong.webp) | 29596 |
| 疾行 | 原型图集第二行第三格 | [jixing.webp](skills/jixing.webp) | 26020 |
| 渔利 | 新增图集第一行第二格 | [yuli.webp](skills/yuli.webp) | 32936 |
| 掷金 | 新增图集第一行第三格 | [zhijin.webp](skills/zhijin.webp) | 24894 |
| 得陇望蜀 | 新增图集第二行第一格 | [delongwangshu.webp](skills/delongwangshu.webp) | 29414 |
| 深沟高垒 | 原型图集第三行第一格 | [shengougolei.webp](skills/shengougolei.webp) | 31582 |
| 处变不惊 | 原型图集第三行第二格 | [chubianbujing.webp](skills/chubianbujing.webp) | 19878 |
| 岁俸 | 新增图集第二行第三格 | [suifeng.webp](skills/suifeng.webp) | 27752 |
| 英姿 | 原型图集第一行第二格 | [yingzi.webp](skills/yingzi.webp) | 27200 |
| 制衡 | 单独生成 | [zhiheng.webp](skills/zhiheng.webp) | 17390 |
| 草船借箭 | 单独生成 | [caochuanjiejian.webp](skills/caochuanjiejian.webp) | 29136 |
| 空城计 | 单独生成 | [kongchengji.webp](skills/kongchengji.webp) | 27604 |

### 原型图集提示词

```text
Use case: illustration-story. Create ONE square sprite atlas of 9 independent original illustrations for a Three Kingdoms tabletop strategy game prototype. EXACT 3 by 3 equal square grid; equal tiles meet at exactly one-third and two-thirds of the canvas in each direction. Fill each whole tile to its boundary; no borders, no gutters, no text, characters, letters, numbers, logos, UI, card frames. Keep each main object fully within the central 60% of its tile, including later portrait crop. Make the silhouettes legible at 42px. Style across all nine: mature painterly Chinese ink wash and mineral pigments, restrained rich paper grain, realistic ancient material, varied subdued tonal grounds and warm brush light. Each tile depicts one object or action. TOP ROW left to right: (1) a teal cloth medicine pouch with a few herbs on warm slate, (2) luminous ivory dice scattered on a dark blue-green lacquer tray, (3) one vermilion military drum and pair of mallets on a warm ochre ground. MIDDLE ROW: (4) a distant unarmed traveler seen from behind walking through a grey-violet pass gate, broad ink-painted silhouette, (5) a pale mourning lantern hanging from bare willow branches over mist, (6) a horse's legs in full gallop kicking up an oblique wash of dust on an olive ink ground. BOTTOM ROW: (7) short fortified earthen rampart behind a moat and palisade on dark moss grey, (8) an upright warm porcelain tea cup on a dark aubergine table with a windswept scroll in the periphery, (9) a cracked green jade pendant in two parts on dusty black silk. Historically flavored, no recognizable portraits. Keep a clearly separate object per tile, no extra tile.
```

### 新增图集提示词

```text
Generate one production sprite sheet for a Three Kingdoms mobile game, with exactly six square, independently composed card illustrations in 3 columns × 2 rows. The canvas must have a 3:2 aspect ratio. Cells touch precisely edge to edge; use equal cells and straight boundaries, without padding, gutters, frames, lettering, numbers, text, labels, or overlay graphics. The attached 3×3 sheet is only a STYLE reference. Match its Chinese ink-and-mineral-color painting, weathered rice paper, restrained historical palette, tangible brush texture and carefully modeled focal objects. Each silhouette remains clear and recognizable in a 44 pixel wide card window. Keep the main object centrally within the middle 75% of its cell, with simple receding backgrounds. Each cell is a separate composition, with no object bridging a boundary. Paint these exact motifs, in reading order:
Top left: a stone way fire and red flame rising close to a fortress wall at dusk, warm vermilion flame against deep ink and smoke, the image for 火攻.
Top center: a fishing net lifted over dark blue-green river water, with a silver ingot visibly caught in its net; rope and reflected ripples, the image for 渔利.
Top right: one bright ivory die showing six black pips tumbling above several loose round bronze coins, with an ochre brown table and a brushstroke trail, the image for 掷金.
Bottom left: an open carved treasure casket containing a large green jade pendant with ochre tassel on muted dark indigo silk, the image for 得陇望蜀.
Bottom center: a sheathed sword partly wrapped in folded linen beneath closed wooden shutters, restrained warm charcoal and purple, the image for 韬光养晦.
Bottom right: an official bronze balance and two orderly silver ingots on a bamboo accounting register, subdued cinnabar cloth and amber paper, the image for 岁俸.
Keep each rendering in the reference's realistic hand-painted game art tradition. A square section must contain only its own motif.
```

## 过河拆桥与三项技能的生成提示词

2026-12-27 分四次生成，均在以下通用提示词后追加对应场景。三项技能的 WebP 编码质量为 90。

```text
Use case: illustration-story. One original square full-bleed mobile Three Kingdoms card painting. Late Han China. Mature semi-realistic Chinese ink and mineral gouache on weathered rice paper, tangible dry brush marks, subdued historic pigments, warm directional light, simple soft background. Make silhouettes legible at 42px, keep the action centered, upper left quiet. No text, writing, symbols, seal, signatures, panels, frame, watermark, or photorealism.
```

- **过河拆桥**　A heavy timber footbridge across raging dark jade rapids snaps in the middle. View diagonally across the river from slightly above. The near half reaches from the lower left, the other from upper right. Focus on the conspicuous open central gap: jagged ochre planks break away from the dark beams, a piece of deck tumbles downward in white spray. A few old wooden railing posts, torn rope, hazy far mountains. No people.
- **制衡**　Close frontal still life of an antique Chinese bronze balance. Both pans clearly suspended at equal height by fine cords from one level crossbeam. In the left pan a large golden bundle of blank rolled bamboo slips tied in vermilion. In the right pan a single hefty patinated bronze military tally shaped like a crouching tiger seen in profile. Elegant undecorated black lacquer stand. Large, distinct lit objects within middle 75% against plain pale smoky jade silk. No money, no other objects.
- **草船借箭**　A single dark wooden Chinese river boat gliding toward us at a three-quarter angle in silver-blue dawn mist. In close-up the near side is lined with tall tied golden sheaves of straw. Dozens of dark arrows are stuck deeply in the straw, their shafts and feathered ends projecting diagonally upwards against the luminous fog. A simple small low canvas canopy, dark teal water and white bow wake. Focus on the shafts bristling from the straw. No people, no sails.
- **空城计**　The Empty City stratagem. Dramatic close frontal view looking up at the broad, wide-open gates of an ancient Chinese fortified city. Directly above the arch, centered on the wall terrace, a lone calm bearded scholar in ivory robes and a black scholar's headcloth sits playing a long dark horizontal seven-string guqin zither with both hands. Make him prominent against a shadowed timber gatehouse. Below him, paired open vermilion doors reveal an empty sunlit road through the arch. Warm ochre stone, grey roof tiles. No other people, no signs.
