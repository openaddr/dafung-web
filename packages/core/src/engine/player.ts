// 玩家构造与查询 helper。
import type { Player, PropertyHolding } from "./model";

interface CreatePlayerOpts {
  id: string;
  name: string;
  guohao: string;
  colorIndex: number;
  isBot: boolean;
  startingCash: number;
}

export function createPlayer(opts: CreatePlayerOpts): Player {
  if (!opts.id.trim()) throw new Error("Player id must not be empty.");
  if (opts.startingCash < 0) throw new Error("Starting cash must be non-negative.");
  return {
    id: opts.id,
    name: opts.name,
    guohao: opts.guohao,
    colorIndex: opts.colorIndex,
    isBot: opts.isBot,
    cash: opts.startingCash,
    isBankrupt: false,
    position: 0,
    capitalIndex: -1,
    skipNextDraw: false,
    properties: [],
    heldSkills: [],
    learnedSkillIds: [],
    treasures: [],
    jinnangHand: [], // 锦囊手牌(#122):开局后经抽牌填充
    get jinnangHandCount() {
      return this.jinnangHand.length;
    },
  };
}

export const findHolding = (player: Player, propertyId: string): PropertyHolding | null =>
  player.properties.find((p) => p.propertyId === propertyId) ?? null;

/** 已确定城主的结算和抉择必须找到对应城池。 */
export function requireHolding(player: Player, propertyId: string): PropertyHolding {
  const holding = findHolding(player, propertyId);
  if (holding === null) throw new Error(`城 ${propertyId} 不在 ${player.guohao} 名下`);
  return holding;
}
