import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { borrowedCardOf, formatBorrowedCard } from "@dafung/core/engine/borrow-arrows";
import { formatCityShieldChange } from "@dafung/core/engine/city-damage";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { BroadcastEvent } from "@dafung/core/engine/broadcast-record";
import { BONUS_DRAW_NAME, type GameEvent } from "@dafung/core/engine/game-events";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { formatExchangeDiscard } from "@dafung/core/engine/jinnang-exchange";
import { formatMoney } from "@dafung/core/engine/money";
import { activeSkillById, skillById } from "@dafung/core/engine/skills";
import type { SeatPresentationState } from "@dafung/core/protocol/seat-record";
import { treasureCatalogEntryOf } from "@app/components/card/treasure-catalog";
import { bankruptcySummary } from "./settlement-reading";
import type { CashLoss, SkillIncome } from "./skill-income";

export const JINNANG_VERDICT = {
  voided: "原来的锦囊失效",
  failed: "原来的锦囊落空",
  restored: "原来的锦囊恢复生效",
};

export type BroadcastResponse =
  | { kind: "played" | "restored"; seat: number; cardId: string }
  | {
      kind: "voided";
      seat: number;
      cardId: string;
      result: Extract<GameEvent, { kind: "jinnangVoided" }>["result"];
    };

export function broadcastResponse(
  state: SeatPresentationState,
  event: BroadcastEvent,
): BroadcastResponse | undefined {
  if (event.kind === "jinnangVoided") {
    return {
      kind: "voided",
      seat: eventSeat(state.players, event),
      cardId: event.cardId,
      result: event.result,
    };
  }
  if (
    event.kind === "jinnangRestored" ||
    (event.kind === "jinnangAnnounced" && event.reaction === true)
  ) {
    return {
      kind: event.kind === "jinnangRestored" ? "restored" : "played",
      seat: eventSeat(state.players, event),
      cardId: event.cardId,
    };
  }
  return undefined;
}

export interface BroadcastNotice {
  readonly seq?: number;
  readonly text: string;
  readonly seat: number | null;
  readonly title: string;
  readonly secondary?: string;
  readonly prevented?: string;
  /** 供城池快查按公开行动回读。归座仍以这笔回执的城主与前后值为准。 */
  readonly cityAid?: {
    tileIndex: number;
    owner: number;
    item: "防" | "盾" | "火";
    expired?: boolean;
    rankingCleared?: boolean;
    before: number;
    after: number;
  };
  /** 同一行动中随弃置、受击或收牌揭晓的简短结果。 */
  readonly outcome?:
    | { kind: "skipDraw"; sourceSeat: number; text: string }
    | { kind: "dismantle"; cardId: string | null; text: string }
    | { kind: "exchange"; discarded: readonly string[]; text: string }
    | { kind: "borrow"; label: string; text: string; cardId: string }
    | { kind: "protection"; tileIndex: number; label: string; text: string };
  readonly figure?: { kind: "money"; amount: number } | { kind: "cards"; count: number };
  /** 金额与触发在播报各占一行。实收行也保留本次触发，查收支无须再配对。 */
  readonly cashReason?: string;
  /** 横征逐席的实际扣款，含明确为零的回执。零款不进入收支流水。 */
  readonly payment?: Extract<GameEvent, { kind: "cashChanged" }>;
  readonly trigger?: {
    name: string;
    moment: Extract<GameEvent, { kind: "skillFired" }>["moment"];
    tileIndex?: number;
    loss?: CashLoss;
    gain?: SkillIncome["gain"];
  };
  readonly soldCity?: number;
}

/** 只说明本张原计免去的效果，避免用后来城况反推当时防值。 */
function preventedEffect(cardId: string) {
  switch (jinnangCardOf(cardId).effect.kind) {
    case "levyAll":
      return "无人扣款";
    case "fireWall":
      return "防御、护盾和火势不变";
    case "cityDamage":
      return "防御和护盾不变";
    case "dismantle":
      return "未弃置锦囊";
    default:
      return undefined;
  }
}

/** 即时回执和近期播报共用公开事件的文案；摘要保留座位、金额与张数。 */
export function formatBroadcastNotice(
  state: SeatPresentationState,
  event: BroadcastEvent,
  income?: SkillIncome,
): BroadcastNotice | null {
  const { board, players } = state;
  const name = (seat: number) => eventSeatPlayer(players, seat, event.kind).guohao;
  const actor = () => eventSeat(players, event);
  const city = (propertyId: string) => board.at(tileIndexOfProperty(board, propertyId)).name;
  const trigger = ({ skillId, moment, propertyId }: SkillIncome["trigger"]) => ({
    name: skillById(skillId).name,
    moment,
    ...(propertyId !== undefined && { tileIndex: tileIndexOfProperty(board, propertyId) }),
  });
  const notice = (
    title: string,
    seat: number | null = null,
    text = seat === null ? title : `${name(seat)} ${title}`,
  ): BroadcastNotice => ({ text, seat, title });
  const aid = (propertyId: string, item: "防" | "盾" | "火", before: number, after: number) => ({
    tileIndex: tileIndexOfProperty(board, propertyId),
    owner: actor(),
    item,
    before,
    after,
  });
  switch (event.kind) {
    case "marchArrived":
      if (event.interceptedBy === undefined) return null;
      return notice(
        `打出半路杀出，${name(actor())} 止步${board.at(event.tileIndex).name}`,
        event.interceptedBy.seat,
      );
    case "propertyDefenseRestored": {
      const receipt = notice(
        `「${city(event.propertyId)}」恢复 ${event.delta} 点防御值${event.damageRanking?.length === 0 ? "，清空伤害排行榜" : ""}`,
      );
      return {
        ...receipt,
        cityAid: {
          ...aid(event.propertyId, "防", event.defense - event.delta, event.defense),
          rankingCleared: event.damageRanking?.length === 0,
        },
      };
    }
    case "propertyShieldChanged": {
      const receipt = notice(`「${city(event.propertyId)}」${formatCityShieldChange(event)}`);
      if (event.reason === "ownershipChanged") return receipt;
      const after = shieldPointsOf(event.shield);
      const before = event.reason === "expired" ? after + event.amount : after - event.amount;
      return {
        ...receipt,
        cityAid: {
          ...aid(event.propertyId, "盾", before, after),
          expired: event.reason === "expired",
        },
      };
    }
    case "propertyBurningChanged":
      if (event.burning !== null) return null;
      return {
        ...notice(`「${city(event.propertyId)}」清除燃烧 ${event.cleared.marks} 枚`),
        cityAid: aid(event.propertyId, "火", event.cleared.marks, 0),
      };
    case "contestPrizeGranted": {
      // 银两和锦囊直接沿用实收和摸牌回执。珍宝按组列名，技能实收另列。
      if (event.prize.kind !== "treasure") return null;
      const seat = actor();
      const { treasures } = event.prize;
      return notice(
        `竞赛奖励 · 珍宝 ${treasures.length} 件`,
        seat,
        `${name(seat)} 领取竞赛奖励 · ${treasures.map((item) => item.name).join("、")}`,
      );
    }
    case "cashChanged": {
      const { delta, reason } = event;
      // 零额只进原计明细，不生成一笔银两变动。
      if (reason === "levyAll" && delta === 0)
        return { ...notice("未扣款（0 两）", actor()), cashReason: reason, payment: event };
      if (
        delta === 0 ||
        reason === "supply" ||
        reason === "stock" ||
        event.cityReward !== undefined ||
        event.cityCashLoss !== undefined ||
        event.cityIncomePropertyId !== undefined
      )
        return null;
      const seat = actor();
      const gain = delta > 0;
      const prize = reason === "contest-prize";
      return {
        ...notice(
          prize ? "竞赛奖励 · 银两" : gain ? "银两到账" : "失去银子",
          seat,
          `${name(seat)} ${prize ? "领取竞赛奖励 " : ""}${gain ? "+" : "−"}${formatMoney(Math.abs(delta))}`,
        ),
        figure: { kind: "money", amount: delta },
        cashReason: reason,
        ...(income && {
          trigger: { ...trigger(income.trigger), loss: income.loss, gain: income.gain },
        }),
        ...(reason === "levyAll" && delta < 0 && { payment: event }),
      };
    }
    case "treasureTradeSkipped":
      return notice(`${city(event.propertyId)} · 不交易`, actor());
    case "treasureReturnedToDeck":
      return notice(`${event.treasure.name}未成交，回归牌堆`);
    case "treasureStolen":
      return notice(`窃得${name(event.victimSeat)}的「${event.treasureName}」`, actor());
    case "assetLiquidated": {
      const seat = actor();
      const { asset } = event;
      const sold =
        asset.kind === "property" ? city(asset.id) : treasureCatalogEntryOf(asset.id).name;
      const title = `变卖「${sold}」`;
      return {
        ...notice(title, seat, `${name(seat)} ${title} +${formatMoney(event.amount)}`),
        figure: { kind: "money", amount: event.amount },
        ...(asset.kind === "property" && { soldCity: tileIndexOfProperty(board, asset.id) }),
      };
    }
    case "playerBankrupt": {
      const seat = actor();
      const { title, secondary } = bankruptcySummary(event, players);
      if (event.creditorSeat === null) return notice(title, seat);
      if (event.sweptCash === 0) return notice(title, seat, `${name(seat)}破产 · 无余银`);
      return { ...notice(title, seat, `${name(seat)}破产 · ${secondary}`), secondary };
    }
    case "jinnangAnnounced":
      return notice(`打出「${event.cardId}」`, actor());
    case "skillActivated": {
      const seat = actor();
      const title = `发动「${activeSkillById(event.skillId).name}」`;
      if (event.skillKind !== "exchange") return notice(title, seat);
      const text = formatExchangeDiscard(event.discardedCardIds);
      return {
        ...notice(`${title}换牌`, seat, `${name(seat)} ${title}，${text}`),
        outcome: { kind: "exchange", discarded: event.discardedCardIds, text },
        figure: { kind: "cards", count: event.discardedCardIds.length },
      };
    }
    case "skillFired": {
      const seat = actor();
      const skill = skillById(event.skillId).name;
      const title = `触发「${skill}」`;
      const borrowed = borrowedCardOf(event);
      if (borrowed !== undefined)
        return {
          ...notice(`${title}，${formatBorrowedCard(borrowed)}`, seat),
          outcome: {
            kind: "borrow",
            cardId: borrowed.cardId,
            label: `${name(seat)} · ${skill}`,
            text: `收下「${borrowed.cardId}」`,
          },
        };
      if (event.skillId !== "kongchengji")
        return {
          ...notice(title, seat),
          trigger: trigger(event),
        };
      if (event.propertyId === undefined) throw new Error("空城计缺少目标城池");
      const tileIndex = tileIndexOfProperty(board, event.propertyId);
      const cityName = board.at(tileIndex).name;
      return {
        ...notice(`${title}，「${cityName}」保留 1 点防御值`, seat),
        outcome: {
          kind: "protection",
          tileIndex,
          label: `${name(seat)} · ${skill}`,
          text: `${cityName}保留 1 点防御值`,
        },
      };
    }
    case "skillGained": {
      const learned = skillById(event.skillId).name;
      const title =
        event.replacedSkillId === null
          ? `习得「${learned}」`
          : `以「${learned}」换下「${skillById(event.replacedSkillId).name}」`;
      return notice(title, actor());
    }
    case "jinnangVoided": {
      const seat = actor();
      if (event.result.kind === "counter") {
        return notice(`反识破，${name(event.result.userSeat)}的「${event.cardId}」作废`, seat);
      }
      const verdict = JINNANG_VERDICT[event.result.verdict];
      return {
        ...notice(`识破${name(event.result.userSeat)}的「${event.cardId}」，${verdict}`, seat),
        prevented: preventedEffect(event.cardId),
      };
    }
    case "jinnangRestored": {
      const seat = actor();
      const title = `「${event.cardId}」恢复生效`;
      return notice(title, seat, `${name(seat)}的${title}`);
    }
    case "jinnangInflicted": {
      const result = notice(`中「${event.cardId}」，下回合跳过摸牌`, event.targetSeat);
      return { ...result, outcome: { kind: "skipDraw", sourceSeat: actor(), text: result.text } };
    }
    case "dismantleResolved": {
      const title =
        event.discardedCardId === null ? "无牌可弃" : `弃置「${event.discardedCardId}」`;
      return {
        ...notice(title, event.targetSeat),
        outcome: {
          kind: "dismantle",
          cardId: event.discardedCardId,
          text: name(event.targetSeat) + title,
        },
      };
    }
    case "jinnangDrawn": {
      const seat = actor();
      const { origin, count } = event;
      const figure = { kind: "cards", count } as const;
      if (origin === "exchange")
        return { ...notice("制衡换入", seat, `${name(seat)} 换入 ${count} 张锦囊`), figure };
      if (origin !== "turn" && origin !== "contest-prize") {
        const source = BONUS_DRAW_NAME[origin];
        return {
          ...notice(`${source} · 补牌`, seat, `${name(seat)} 因「${source}」摸到 ${count} 张锦囊`),
          figure,
        };
      }
      const prize = origin === "contest-prize";
      return {
        ...notice(
          prize ? "竞赛奖励 · 锦囊" : "摸锦囊",
          seat,
          `${name(seat)} ${prize ? "领取竞赛奖励" : "摸"} ${count} 张锦囊`,
        ),
        figure,
      };
    }
    case "trendRestUnpaid":
      return notice(
        "休养生息 · 余牌不足均分",
        null,
        `${event.seats.map(name).join("、")}本轮休养，余牌不足均分`,
      );
    case "jinnangExhausted":
      return notice("锦囊已空", actor());
    case "turnDrawSkipped":
      return notice("跳过摸牌阶段", actor(), `${name(actor())} 因「兵粮寸断」跳过摸牌阶段`);
    default:
      return null;
  }
}
