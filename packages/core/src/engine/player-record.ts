import type { Player, PropertyHolding } from "./model";
import { netWorth } from "./networth";
import type { TreasureDef } from "./treasures";

/** 存档、事件和座位摘要按相同的白名单复制公开字段。 */
export type HoldingRecord = Pick<
  PropertyHolding,
  "propertyId" | "level" | "group" | "defense" | "burning" | "shield" | "damageRanking"
>;
export type TreasureRecord = Pick<TreasureDef, "id" | "name" | "level" | "desc">;

export function holdingRecordOf({
  propertyId,
  level,
  group,
  defense,
  burning,
  shield,
  damageRanking,
}: HoldingRecord): HoldingRecord {
  if (
    shield !== undefined &&
    (defense <= 0 ||
      !Number.isSafeInteger(shield.points) ||
      shield.points <= 0 ||
      !Number.isSafeInteger(shield.expiresRound) ||
      shield.expiresRound <= 0)
  )
    throw new Error(`城池 ${propertyId} 的护盾点数或到期轮次无效`);
  return {
    propertyId,
    level,
    group,
    defense,
    burning: burning === null ? null : { ...burning },
    ...(shield === undefined ? {} : { shield: { ...shield } }),
    damageRanking: damageRanking.map((entry) => ({ ...entry })),
  };
}

export function treasureRecordOf({ id, name, level, desc }: TreasureRecord): TreasureRecord {
  return {
    id,
    name,
    level,
    ...(desc === undefined ? {} : { desc }),
  };
}

export interface PublicPlayerRecord extends Pick<
  Player,
  | "id"
  | "name"
  | "guohao"
  | "colorIndex"
  | "isBot"
  | "cash"
  | "isBankrupt"
  | "position"
  | "capitalIndex"
  | "skipNextDraw"
  | "heldSkills"
> {
  netWorth: number;
  properties: HoldingRecord[];
  treasures: TreasureRecord[];
}

export function publicPlayerRecordOf(player: Player): PublicPlayerRecord {
  return {
    id: player.id,
    name: player.guohao || player.name,
    guohao: player.guohao,
    colorIndex: player.colorIndex,
    isBot: player.isBot,
    cash: player.cash,
    netWorth: netWorth(player),
    isBankrupt: player.isBankrupt,
    position: player.position,
    capitalIndex: player.capitalIndex,
    skipNextDraw: player.skipNextDraw,
    properties: player.properties.map(holdingRecordOf),
    heldSkills: player.heldSkills.map((skill) => ({ ...skill })),
    treasures: player.treasures.map(treasureRecordOf),
  };
}
