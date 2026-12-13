// 组件收口：牌架按锦囊首标签和目录陈列，单张锦囊用 Base UI Button 传递手势。
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type Ref,
} from "react";
import { Button } from "@base-ui/react/button";
import { JinnangCardDetail, MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { useLongPress } from "@app/hooks/use-long-press";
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
import { TESTIDS } from "./testids";
import "./hand-rack.css";
import "./stacked-hand.css";

const HAND_TAG_ORDER: Record<JinnangTag, number> = { 谋: 0, 攻: 1, 守: 2, 援: 3, 即时: 4 };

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
        {/* 可达名:牌名即标题(sr-only,视觉由 JinnangCardDetail 的 dt-ming 承担) */}
        <DialogTitle className="sr-only">{def.id}</DialogTitle>
        {isNarrow && <div aria-hidden="true" className="jinnang-detail-grab" />}
        {/* 居中面板题名区拖动把手(#674):透明条覆盖牌名行一带(22px 内衬 + 26px
            牌名),允许触屏拖动——题名在 JinnangCardDetail 的
            dt-ming(card/ 目录只读消费,无法摊其上),以覆盖条代替;窄屏贴底抽屉
            形态不渲染把手 = 禁用拖动(断点单源 useIsNarrow/IS_NARROW_QUERY)。
            #708:z-2 恒在钉住牌名带(z-1)之上,牌名钉住后把手热区不受遮。 */}
        {!isNarrow && (
          <DialogDragHandle
            aria-hidden="true"
            className="absolute inset-x-0 top-0 z-[2] h-[52px]"
            testid={TESTIDS.modalDragHandle}
          />
        )}
        {/* 体部内滚(#708):滚动归 scroll-area 视口;牌名行 sticky 钉住机制在
            hand-rack.css,面板内衬/底色不动 */}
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

interface RackCardProps {
  cardId: string;
  handIndex: number;
  displayIndex: number;
  state: CardState;
  selected: boolean;
  locked: boolean;
  detailOpen: boolean;
  onSelect?: () => void;
  onInspect: () => void;
}

// 限时应答接管右栏时，原牌架仍挂载。尚未完成的轻触和长按都随原牌架暂停。
function cardBlocked(button: Element) {
  return button.closest("[hidden], [inert], :disabled") !== null;
}

function RackCard({
  cardId,
  handIndex,
  displayIndex,
  state,
  selected,
  locked,
  detailOpen,
  onSelect,
  onInspect,
}: RackCardProps) {
  const press = useLongPress();
  const pointer = useRef<number | null>(null);
  const chargeTimer = useRef<number | null>(null);
  const [charging, setCharging] = useState(false);
  const [inspectedByHold, setInspectedByHold] = useState(false);
  useEffect(
    () => () => {
      if (chargeTimer.current !== null) window.clearTimeout(chargeTimer.current);
    },
    [],
  );
  const stopCharging = () => {
    if (chargeTimer.current !== null) {
      window.clearTimeout(chargeTimer.current);
      chargeTimer.current = null;
      setCharging(false);
    }
  };
  const stopPress = (event: PointerEvent) => {
    press.end(event);
    if (!press.armed()) stopCharging();
  };
  const showGlow = charging || (inspectedByHold && detailOpen);
  return (
    <Button
      type="button"
      disabled={locked}
      data-testid={TESTIDS.jinnangCard(cardId)}
      data-hand-index={handIndex}
      data-tap-target=""
      data-card-state={state}
      aria-label={`${cardId}，第 ${displayIndex + 1} 张`}
      aria-pressed={onSelect === undefined ? undefined : selected}
      className={"stacked-hand-card" + (showGlow ? " press-glow" : "")}
      onPointerDown={(event) => {
        if (!event.isPrimary) return;
        const button = event.currentTarget;
        pointer.current = event.pointerId;
        press.start(event, () => {
          stopCharging();
          if (cardBlocked(button)) return;
          setInspectedByHold(true);
          onInspect();
        });
        if (state === "inspect") {
          stopCharging();
          chargeTimer.current = window.setTimeout(() => setCharging(true), 300);
        }
      }}
      onPointerMove={(event) => {
        press.move(event);
        if (!press.armed()) stopCharging();
      }}
      onPointerUp={stopPress}
      onPointerCancel={stopPress}
      onPointerLeave={stopPress}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        // 换牌、换窗或抬手时改投到其他按钮的尾随点击没有对应的起按。无障碍激活不带触点。
        if (event.detail !== 0) {
          if (pointer.current === null) return;
          if ("pointerId" in event.nativeEvent && event.nativeEvent.pointerId !== pointer.current)
            return;
          pointer.current = null;
        }
        if (press.consumeClick(event) || cardBlocked(event.currentTarget)) return;
        setInspectedByHold(false);
        if (onSelect !== undefined) onSelect();
        else onInspect();
      }}
    >
      <MatchJinnangCardFace cardId={cardId} />
    </Button>
  );
}

export interface HandPlayWindow {
  options: readonly ChoiceOption[];
  targeting: boolean;
  selected: ChoiceOption | null;
  selectedHandIndex: number | null;
  canSelect: boolean;
  onSelect: (option: ChoiceOption | null) => void;
}

export interface HandReactionWindow {
  playable: readonly ReactionCardOption[];
  seq: number;
  selection: ReactionCardOption | null;
  onSelect: (handIndex: number) => void;
}

export type RackInspection = { key: string; cardId: string; unavailableReason?: string };

interface HandRackProps {
  skillSwapUnavailable?: string;
  ref?: Ref<HTMLElement>;
  hand: readonly string[];
  playWindow?: HandPlayWindow;
  reaction?: HandReactionWindow;
  detailKey: string | null;
  onInspect: (inspection: RackInspection) => void;
}

export const HandRack = memo(function HandRack({
  ref,
  hand,
  skillSwapUnavailable,
  playWindow,
  reaction,
  detailKey,
  onInspect,
}: HandRackProps) {
  const targeting = playWindow?.targeting === true;
  // 同名牌也按实际牌位区分。换序或切换操作时卸载旧按钮，一并撤销未完成的长按。
  const rackKey = JSON.stringify([hand, reaction?.seq, playWindow?.canSelect]);
  const cardListRef = useRef<HTMLDivElement>(null);
  const selectedHandIndex =
    playWindow === undefined ? reaction?.selection?.handIndex : playWindow.selectedHandIndex;
  useLayoutEffect(() => {
    if (selectedHandIndex == null || targeting) return;
    cardListRef.current
      ?.querySelector(".stacked-hand-card[aria-pressed='true']")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [rackKey, selectedHandIndex, targeting]);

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

  const select = (option: ChoiceOption | null) => {
    if (playWindow?.canSelect !== true) return;
    playWindow.onSelect(option);
  };

  const displayedCards = hand
    .map((cardId, handIndex) => {
      const order = HAND_CARD_ORDER.get(cardId);
      if (order === undefined) throw new Error(`手牌位置 ${handIndex} 对应未登记锦囊 ${cardId}`);
      return { cardId, handIndex, ...order };
    })
    .sort(
      (a, b) =>
        a.tagOrder - b.tagOrder || a.catalogIndex - b.catalogIndex || a.handIndex - b.handIndex,
    );
  return (
    <section
      ref={ref}
      data-testid={reaction === undefined ? TESTIDS.jinnangRack : TESTIDS.reactionHand}
      aria-label="手牌架"
      className="stacked-hand"
    >
      {hand.length > 0 ? (
        <div
          key={rackKey}
          ref={cardListRef}
          data-testid={TESTIDS.jinnangHand}
          className={hand.length > 3 ? "stacked-hand-cards overlapping" : "stacked-hand-cards"}
        >
          {displayedCards.map(({ cardId, handIndex }, displayIndex) => {
            const key = `${cardId}:${handIndex}`;
            const option = cardOptions.get(handIndex);
            if (playWindow !== undefined && !targeting && option?.id !== cardId)
              throw new Error(`手牌位置 ${handIndex} 的锦囊选项与 ${cardId} 不符`);
            const selected = selectedHandIndex === handIndex;
            const canRespond = responseSlots.has(handIndex);
            const state = targeting
              ? "target"
              : option !== undefined
                ? option.available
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
            let onPick: (() => void) | undefined;
            if (option !== undefined) onPick = () => select(selected ? null : option);
            else if (reaction !== undefined && canRespond)
              onPick = () => reaction.onSelect(handIndex);
            return (
              <RackCard
                key={key}
                cardId={cardId}
                handIndex={handIndex}
                displayIndex={displayIndex}
                state={state}
                selected={selected}
                locked={playWindow !== undefined && !playWindow.canSelect}
                detailOpen={detailKey === key}
                onSelect={onPick}
                onInspect={() => onInspect({ key, cardId, unavailableReason })}
              />
            );
          })}
        </div>
      ) : (
        <p className="hand-rack-empty">暂无锦囊</p>
      )}
    </section>
  );
});
