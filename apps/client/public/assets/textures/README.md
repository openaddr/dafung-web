# 纹理素材

棋盘与界面使用的位图可在[素材清单](../manifest.json)按 `texture:` 前缀查找。来源与授权见[素材登记](../CREDITS.md)。

- 纹理接线可用 SVG `<image href="/assets/textures/…" preserveAspectRatio="xMidYMid slice">`。
- 项目生成的 WebP 可原样入库。在素材清单登记生成方法、使用授权和产物链接，在来源记录中附上产物与生成提示词。
- 退役时删除文件，在素材清单和授权条目中标记 `retired`，保留已有来源。

## V27 对局素材

离线原型 `match-ui-review-v27.html` 的 SHA-256 为 `d89b82ae3dd23cf0f982ac3309983949b58fb2ad97fcfe3f75f5963d27dd432f`。关中图和中原争霸共用沙盘地形及城楼素材。定档记录见 [#1707](https://github.com/openaddr/dafung-web/issues/1707)。

| 入库素材 | 原型位置 | 取用方式 |
| --- | --- | --- |
| [沙盘地形](match-board-v27.webp) | `--terrain` | 原 WebP 字节 |
| [案几木纹](match-table-v27.webp) | `--table-wood` | 原 WebP 字节 |
| [四档城楼](match-cities-v27.webp) | `#fort-source` | 原 WebP 字节 |
| [屋顶蒙版](match-cities-roof-v27.webp) | `fort-new-pigment-0-1` 至 `fort-new-pigment-3-1` 的四张 `feImage` | 提取四张 PNG 的 Alpha，按县、郡、奇、名排列为 2×2 图册，无损保存并逐像素核对 |

V27 定档以四级屋面色阶表现等级。现行图稿沿用该蒙版按城主席色给瓦面、檐口和堡顶着色，墙体沿用同一底图。城池等级由台基立石表示。
