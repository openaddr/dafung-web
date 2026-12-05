# 官方技能扩展「破阵」

本包在 `skills` 中登记主动技「破阵」（`pozhen`）。开局装载本包后，各席均可从全场技能池抽到这项技能。发动时本回合下次行军多走一步，冷却三轮。

分发文件为 `manifest.json` 与 `index.js`，技能定义位于 `src/index.ts`。包接口见[扩展契约](../../src/engine/extension-contract.ts)。

## 从源码再生成编译产物

```bash
cd packages/core/extensions/skill-pozhen
../../../../node_modules/.bin/esbuild src/index.ts --format=esm --target=es2022 --charset=utf8 --outfile=index.js
```
