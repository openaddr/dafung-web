// 地图展示名解析 hook(C6 收口):首页与单机配置页共用同一份「id → name」逻辑。
// 清单经 useMapCatalog 单源拉取;名字未解析前显示 id——待数据语义,非兜底。
// 首次打开时清单与页面同时加载，失败可从地图选择面板重试。
import type { MapSource } from "@dafung/core/engine/map-source";
import { useMapCatalog } from "./useMapCatalog";

/** 解析地图展示名;清单到达前显示 id,到达后为真实名。 */
export function useMapName(mapSource: MapSource, mapId: string | null): string {
  const { entries, error } = useMapCatalog(mapSource);
  if (mapId === null) {
    if (error !== null) return `地图清单加载失败：${error}`;
    return entries === null ? "地图清单加载中…" : "请选择地图";
  }
  const found = entries?.find((e) => e.id === mapId);
  return found ? found.name : mapId;
}
