import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type { JinnangReactionView, ReactionCardSpend } from "@dafung/core/engine/reaction-window";
import type { PublicAction } from "./public-actions";
import type { PublicCard } from "./public-cards";

/** 开窗公告的上一叠只含实扣过的牌。最后一张随本窗出牌席公开。 */
export function announcedCards({ userSeat, cardId, counter }: JinnangReactionView) {
  const current = { seat: userSeat, cardId };
  return counter === undefined
    ? { root: current, responses: [] }
    : {
        root: { seat: counter.rootUserSeat, cardId: counter.rootCardId },
        responses: [...counter.previous, current],
      };
}

export function isCounter(cardId: string) {
  return jinnangCardOf(cardId).effect.kind === "counter";
}

/** 一窗至多采用一张识破。末答者、草选和手牌位置均不在公开关系中。 */
export function spentCounter(spent: readonly ReactionCardSpend[]) {
  if (!spent.length || !isCounter(spent[0].cardId)) return;
  const { seat, cardId } = spent[0];
  return { seat, cardId };
}

/** 按整叠的公开次序指回上一张牌。同席同名的牌仍逐张区分。 */
export function counterLinks<Card extends PublicCard>({
  root,
  responses,
}: {
  root: PublicCard;
  responses: readonly Card[];
}) {
  return responses.map((card, index) => ({
    order: index + 1,
    card,
    target: index === 0 ? root : responses[index - 1],
  }));
}

type Seats = readonly { guohao: string }[];
type CounterLink = ReturnType<typeof counterLinks>[number];

export function counterTargetText({ order, target }: CounterLink, seats: Seats) {
  const owner = seats[target.seat].guohao;
  return order === 1 ? `${owner}的${target.cardId}` : `第${order - 1}张识破（${owner}）`;
}

export function counterLinkText(link: CounterLink, seats: Seats) {
  const { seat, cardId } = link.card;
  return `${seats[seat].guohao}用${cardId}应对${counterTargetText(link, seats)}`;
}

/** 城池易主或原计作废时，仍取宣布时的城主。 */
function targetSeats(targets: PublicAction["declaredTargets"]) {
  if (!targets) throw new Error("识破缺少原计目标");
  if (targets.kind === "seat") return targets.ids;
  if (targets.fireWall) return targets.fireWall.ownerSeats;
  if (targets.ownerSeat === undefined) throw new Error("识破缺少原计目标城主");
  return [targets.ownerSeat];
}

/** 读取已揭晓的行动。公共日志只保存实际采用后的出牌宣布，原计是否生效只读终判。 */
export function actionCounterChain({ source, receipts, verdict, declaredTargets }: PublicAction) {
  if (source.kind !== "jinnang") return;
  const responses = receipts.flatMap((row) => {
    if (row.kind !== "notice" || row.response?.kind !== "played") return [];
    const { seat, cardId } = row.response;
    if (!isCounter(cardId)) return [];
    if (row.seq === undefined) throw new Error("识破缺少公开序号");
    return [{ seat, cardId, seq: row.seq }];
  });
  if (!responses.length) return;
  const root = { seat: source.seat, cardId: source.cardId };
  const event = verdict?.event;
  return {
    root,
    targetSeats: targetSeats(declaredTargets),
    links: counterLinks({ root, responses }),
    verdict:
      event?.kind === "jinnangRestored"
        ? ("restored" as const)
        : event?.result.kind === "whole"
          ? event.result.verdict
          : undefined,
  };
}

/** 逐张读清指向。收窗的中间作废事件与下一张识破只列一次，原计的终判单独保留。 */
export function counterReadout(action: PublicAction, seats: Seats) {
  const chain = actionCounterChain(action);
  if (!chain) return action.receipts;
  return action.receipts
    .filter(
      (row) =>
        !(
          row.kind === "notice" &&
          row.response?.kind === "voided" &&
          row.response.result.kind === "counter"
        ),
    )
    .map((row) => {
      if (row.kind !== "notice" || row.response?.kind !== "played") return row;
      const link = chain.links.find(({ card }) => card.seq === row.seq);
      if (!link) throw new Error("识破回执缺少所指的牌");
      return { ...row, text: counterLinkText(link, seats) };
    });
}
