// 控制器注册表:各屏经此取当前 GameController,单机注册 LocalController,联机注册 OnlineController。
// 实例持有方法与连接,放在模块级而不进入 zustand 可序列化状态。
import type { SeatBoardMap } from "@dafung/core/protocol/seat-queries";
import type { GameController } from "./controller";

let current: GameController | null = null;

/** 切换对局时由旧控制器释放连接和演出资源。 */
export function setController(controller: GameController | null): void {
  if (current && current !== controller) current.destroy();
  current = controller;
}

/** 取当前控制器(null = 尚未开局)。屏幕组件用它做交互入口。 */
export function getController(): GameController | null {
  return current;
}

/** 取当前对局的静态查询上下文(board/catalog;null = 尚未开局),供渲染层查城名与地产定义。 */
export function getControllerContext(): SeatBoardMap | null {
  return current?.mapContext ?? null;
}
