// 组件收口：牌架按锦囊首标签和目录陈列，单张锦囊用 Base UI Button 传递手势。
import {
  memo,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type Ref,
  type RefObject,
} from "react";
import { Button } from "@base-ui/react/button";
import { useStore } from "zustand";
import { JinnangCardDetail, MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { refreshHandDraws } from "@app/fx/hand-draw";
import { useIsNarrow } from "@app/hooks/use-media-query";
import { RoundClose } from "@app/screens/shared/RoundClose";
import {
  JINNANG_CARDS,
  jinnangCardOf,
  SKILL_SWAP_CARD,
  type JinnangTag,
} from "@dafung/core/engine/jinnang";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import type { ReactionCardOption } from "@dafung/core/protocol/reaction-choices";
import { JINNANG_WRONG_PHASE, jinnangUnavailableReason } from "./jinnang-play";
import { cardBlocked, useHandRackGesture, type RackPreviewStore } from "./use-hand-rack-gesture";
import { TESTIDS } from "./testids";

const HAND_COLUMNS = 4;
const HAND_TAG_ORDER: Record<JinnangTag, number> = { 谋: 0, 攻: 1, 守: 2, 援: 3, 即时: 4 };
const RackFace = memo(MatchJinnangCardFace);

const HAND_CARD_ORDER = new Map(
  JINNANG_CARDS.map(({ id, tags }, catalogIndex) => {
    const tagOrder = HAND_TAG_ORDER[tags[0]];
    if (tagOrder === undefined) throw new Error(`锦囊 ${id} 的首标签不能用于手牌陈列`);
    return [id, { tagOrder, catalogIndex }] as const;
  }),
);

export function JinnangDetailSheet({
  cardId,
  unavailableReason,
  onClose,
}: {
  cardId: string;
  unavailableReason?: string;
  onClose: () => void;
}) {
  const isNarrow = useIsNarrow();
  const def = jinnangCardOf(cardId);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-testid={TESTIDS.jinnangDetail}
        /* 挂载不夺焦(ScrollShell 先例):详情是只读浮层,焦点留在触发牌上,
            Esc 直关即可;底件 finalFocus 默认还焦触发元素,不另配。 */
        initialFocus={false}
        aria-label={`锦囊详情:${def.id}`}
        // 抽屉贴安全区底边，关闭和最小化的 48px 触区随整个面板内移。
        // 宽裕屏沿用安全区中线和拖动位移。两种形态都只滚动正文。
        className={
          isNarrow
            ? "jinnang-detail-sheet left-(--safe-left) bottom-(--safe-bottom) top-auto translate-x-0 translate-y-0 w-(--safe-width) overflow-hidden max-h-[min(calc(100dvh-64px),var(--safe-height))] rounded-b-none rounded-t-[14px] px-5 pb-4"
            : "jinnang-detail-sheet bottom-[calc(var(--safe-bottom)+16px)] top-auto translate-y-[var(--drag-y,0px)] w-max max-w-[min(92vw,var(--safe-width))] overflow-hidden max-h-[min(calc(100dvh-64px),calc(var(--safe-height)-16px))] px-6 pb-5"
        }
      >
        {/* × 关闭钮(#530):弹层内唯一可见出口;制式单源 shared/RoundClose(C8)。
            z-10 恒在拖动把手条之上,热区不受遮。 */}
        <RoundClose />
        {/* 牌名和类别留在牌面。限时应答入口展开时，题头仍能说明当前查阅对象。 */}
        <DialogTitle className="sr-only">{def.id}</DialogTitle>
        {isNarrow && <div aria-hidden="true" className="jinnang-detail-grab" />}
        {!isNarrow && (
          <DialogDragHandle
            aria-hidden="true"
            className="absolute inset-x-0 top-0 z-[2] h-[52px]"
            testid={TESTIDS.modalDragHandle}
          />
        )}
        <ScrollArea className="jinnang-detail-scroll">
          <JinnangCardDetail
            cardId={cardId}
            presentation="match"
            unavailableReason={unavailableReason}
          />
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

type CardState = "available" | "unavailable" | "reaction" | "target" | "inspect";

export interface HandPlayWindow {
  options: readonly ChoiceOption[];
  stratagem?: (ChoiceOption & { asCardId: string }) | null;
  targeting: boolean;
  selected: ChoiceOption | null;
  asCardId?: string;
  selectedHandIndex: number | null;
  /** 制衡按原牌位逐张切换，滚动不影响已选牌。 */
  exchangeSelection?: ReadonlySet<number>;
  canSelect: boolean;
  onSelect: (option: ChoiceOption | null) => void;
}

export interface HandReactionWindow {
  playable: readonly ReactionCardOption[];
  seq: number;
  selection: ReactionCardOption | null;
  onSelect: (handIndex: number) => void;
}

export type RackInspection = {
  key: string;
  handIndex: number;
  cardId: string;
  unavailableReason?: string;
};

export interface HandRackHandle {
  focusCard: (handIndex: number) => void;
}

interface HandRackProps {
  preview: RackPreviewStore;
  stratagemId?: string;
  stratagemUsed?: boolean;
  skillSwapUnavailable?: string;
  ref?: Ref<HandRackHandle>;
  scope?: string | null;
  suspended?: boolean;
  hand: readonly string[];
  playWindow?: HandPlayWindow;
  reaction?: HandReactionWindow;
  detailKey: string | null;
  onInspect: (inspection: RackInspection) => void;
}

const RackButton = memo(function RackButton({
  cardId,
  handIndex,
  index,
  state,
  disabled,
  selected,
  exchanging,
  preview,
  glow,
  reason,
  stratagem,
  asCardId,
  read,
}: {
  cardId: string;
  handIndex: number;
  index: number;
  state: CardState;
  disabled: boolean;
  selected?: boolean;
  exchanging: boolean;
  preview: RackPreviewStore;
  glow: boolean;
  reason?: string;
  stratagem?: string;
  asCardId?: string;
  read: RefObject<(index: number) => void>;
}) {
  const lift = useStore(preview, ({ card, charging }) => {
    if (card?.index === index) return charging ? "charging" : "held";
    return selected && (card === null || exchanging) ? "selected" : "rest";
  });
  const playedAs = lift === "selected" ? asCardId : undefined;
  const face = <RackFace cardId={cardId} asCardId={playedAs} />;
  // 等待点选沙盘时沿用原来的排与牌位，整架只读，读屏只保留打出的这一张。
  if (state === "target") {
    return (
      <div
        className="stacked-hand-card"
        data-card-state={state}
        data-raised={selected || undefined}
        data-hand-index={handIndex}
        data-testid={selected ? TESTIDS.jinnangTargetCard : undefined}
        role={selected ? "group" : undefined}
        aria-label={
          selected ? (playedAs === undefined ? cardId : `${cardId}当作${playedAs}`) : undefined
        }
        aria-hidden={!selected}
      >
        {face}
      </div>
    );
  }
  const action = selected
    ? "取消选择"
    : reason !== undefined && stratagem === undefined
      ? "查看牌文"
      : state === "reaction"
        ? "选择应答锦囊"
        : "选择锦囊";
  return (
    <Button
      type="button"
      disabled={disabled}
      data-testid={TESTIDS.jinnangCard(cardId)}
      data-hand-index={handIndex}
      data-rack-index={index}
      data-tap-target=""
      data-card-state={state}
      data-raised={lift !== "rest" || undefined}
      data-exchange-preview={(exchanging && (lift === "held" || lift === "charging")) || undefined}
      aria-label={`${cardId}，第 ${index + 1} 张`}
      aria-description={
        playedAs !== undefined
          ? `${action}，已当作${playedAs}`
          : [action, reason, stratagem === undefined ? undefined : `可当作${stratagem}`]
              .filter(Boolean)
              .join("，")
      }
      aria-haspopup={selected === undefined ? "dialog" : undefined}
      aria-pressed={selected}
      className={"stacked-hand-card" + (lift === "charging" || glow ? " press-glow" : "")}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        // 触屏在松手时完成。读屏激活没有触点，单独响应无触点点击。
        if (event.detail === 0 && !cardBlocked(event.currentTarget)) read.current(index);
      }}
    >
      {face}
    </Button>
  );
});

function rackCard(list: HTMLElement, handIndex: number) {
  const card = list.querySelector<HTMLElement>(`[data-hand-index="${handIndex}"]`);
  if (card === null) throw new Error(`手牌架缺少手牌位置 ${handIndex}`);
  return card;
}

export const HandRack = memo(function HandRack({
  preview,
  stratagemId,
  stratagemUsed,
  ref,
  scope,
  suspended,
  hand,
  skillSwapUnavailable,
  playWindow,
  reaction,
  detailKey,
  onInspect,
}: HandRackProps) {
  const targeting = playWindow?.targeting === true;
  const exchangeSelection = playWindow?.exchangeSelection;
  const chance =
    stratagemId === undefined
      ? undefined
      : stratagemUsed
        ? "已用"
        : playWindow?.asCardId !== undefined ||
            (playWindow?.canSelect && playWindow.stratagem?.available)
          ? "可用"
          : "未用";
  // 同名牌也按实际牌位区分。换序或切换操作时卸载旧按钮，一并撤销未完成的长按。
  const rackKey = JSON.stringify([scope, hand, reaction?.seq]);
  const selectedHandIndex =
    playWindow === undefined ? reaction?.selection?.handIndex : playWindow.selectedHandIndex;

  const responseSlots = new Set<number>();
  if (reaction !== undefined) {
    for (const { cardId, handIndex } of reaction.playable) {
      if (hand[handIndex] !== cardId)
        throw new Error(`反应锦囊 ${cardId} 与手牌位置 ${handIndex} 不符`);
      responseSlots.add(handIndex);
    }
  }

  const cardOptions = new Map<number, ChoiceOption>();
  if (playWindow !== undefined) {
    for (const option of playWindow.options) {
      if (isSkillOption(option)) continue;
      if (option.handIndex === undefined) throw new Error(`锦囊选项 ${option.id} 缺少手牌位置`);
      cardOptions.set(option.handIndex, option);
    }
  }

  const order = useMemo(
    () =>
      hand
        .map((cardId, handIndex) => {
          const order = HAND_CARD_ORDER.get(cardId);
          if (order === undefined)
            throw new Error(`手牌位置 ${handIndex} 对应未登记锦囊 ${cardId}`);
          return { cardId, handIndex, ...order };
        })
        .sort(
          (a, b) =>
            a.tagOrder - b.tagOrder || a.catalogIndex - b.catalogIndex || a.handIndex - b.handIndex,
        ),
    [hand],
  );
  const displayedCards = order.map(({ cardId, handIndex }, index) => {
    const key = `${cardId}:${handIndex}`;
    const option = cardOptions.get(handIndex);
    if (playWindow !== undefined && !targeting && option?.id !== cardId)
      throw new Error(`手牌位置 ${handIndex} 的锦囊选项与 ${cardId} 不符`);
    const selected =
      exchangeSelection === undefined
        ? selectedHandIndex === handIndex
        : exchangeSelection.has(handIndex);
    const canRespond = responseSlots.has(handIndex);
    const state: CardState = targeting
      ? "target"
      : option !== undefined
        ? option.available || playWindow?.stratagem?.available
          ? "available"
          : "unavailable"
        : reaction !== undefined
          ? canRespond
            ? "reaction"
            : "unavailable"
          : "inspect";
    const unavailableReason =
      state === "inspect"
        ? cardId === SKILL_SWAP_CARD && skillSwapUnavailable !== undefined
          ? skillSwapUnavailable
          : JINNANG_WRONG_PHASE
        : option !== undefined && !option.available
          ? jinnangUnavailableReason(option)
          : state === "unavailable"
            ? "本次响应不可用"
            : undefined;

    return {
      index,
      cardId,
      handIndex,
      key,
      option,
      state,
      selected,
      canRespond,
      unavailableReason,
    };
  });

  // 每排单独承接横滑，所有排共用右栏的滚动位置。
  const rows = Array.from({ length: Math.ceil(hand.length / HAND_COLUMNS) }, (_, i) =>
    displayedCards.slice(i * HAND_COLUMNS, (i + 1) * HAND_COLUMNS),
  );
  const cardListRef = useRef<HTMLDivElement>(null);
  const firstResponse = displayedCards.find((card) => card.canRespond)?.handIndex;
  const previousRack = useRef<string | null>(null);
  useImperativeHandle(ref, () => ({
    focusCard(handIndex) {
      rackCard(cardListRef.current!, handIndex).focus({ preventScroll: true });
    },
  }));
  useLayoutEffect(() => {
    if (!suspended) refreshHandDraws();
  }, [rackKey, suspended]);
  useLayoutEffect(() => {
    // 初次应答带到首张可答牌。选牌时给新展开的牌文让位，撤选或上下滚动不再牵回。
    const opening = previousRack.current !== rackKey;
    previousRack.current = rackKey;
    const reveal =
      selectedHandIndex != null ? selectedHandIndex : opening ? firstResponse : undefined;
    if (reveal !== undefined && !targeting)
      rackCard(cardListRef.current!, reveal).scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
  }, [rackKey, firstResponse, selectedHandIndex, targeting]);

  const activate = (index: number, kind: "tap" | "slide" | "inspect" | "read") => {
    const { cardId, handIndex, key, option, selected, canRespond, unavailableReason } =
      displayedCards[index];
    if (kind === "slide") rackCard(cardListRef.current!, handIndex).focus({ preventScroll: true });
    if (kind === "inspect" || (option === undefined && !canRespond)) {
      onInspect({ key, handIndex, cardId, unavailableReason });
      return;
    }
    if (kind === "slide" && selected) return;
    if (playWindow !== undefined && option !== undefined) {
      if (playWindow.canSelect)
        playWindow.onSelect(selected && exchangeSelection === undefined ? null : option);
    } else if (reaction !== undefined) reaction.onSelect(handIndex);
  };
  const gesture = useHandRackGesture(
    JSON.stringify([
      rackKey,
      targeting,
      suspended,
      playWindow?.canSelect,
      selectedHandIndex,
      exchangeSelection === undefined ? null : [...exchangeSelection],
      detailKey,
    ]),
    preview,
    displayedCards,
    activate,
  );
  // 只有预览、草选或可用性变化的按钮需要更新。事件始终读取最近一次提交的牌序和授权。
  const readCard = (index: number) => activate(index, "read");
  const read = useRef(readCard);
  useLayoutEffect(() => {
    read.current = readCard;
  });

  return (
    <section
      data-testid={reaction === undefined ? TESTIDS.jinnangRack : TESTIDS.reactionHand}
      aria-label="手牌架"
      aria-description={chance && `妙计${stratagemId}，本轮${chance}`}
      data-stratagem={chance}
      className="stacked-hand"
      style={rows.length > 0 ? ({ "--hand-columns": rows[0].length } as CSSProperties) : undefined}
    >
      {hand.length > 0 ? (
        <div
          key={rackKey}
          ref={cardListRef}
          {...(targeting ? {} : gesture)}
          data-testid={TESTIDS.jinnangHand}
          className="stacked-hand-cards"
          data-split={rows.length > 1 || undefined}
        >
          {rows.map((row) => (
            <div key={row[0].index} className="stacked-hand-row">
              {row.map((card) => (
                <RackButton
                  key={card.key}
                  cardId={card.cardId}
                  handIndex={card.handIndex}
                  index={card.index}
                  state={card.state}
                  exchanging={exchangeSelection !== undefined}
                  disabled={playWindow !== undefined && !playWindow.canSelect}
                  selected={
                    targeting || card.option !== undefined || card.canRespond
                      ? card.selected
                      : undefined
                  }
                  preview={preview}
                  glow={detailKey === card.key}
                  reason={card.unavailableReason}
                  asCardId={card.selected ? playWindow?.asCardId : undefined}
                  stratagem={
                    playWindow?.stratagem?.available ? playWindow.stratagem.asCardId : undefined
                  }
                  read={read}
                />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <p className="hand-rack-empty">暂无锦囊</p>
      )}
    </section>
  );
});
