// 组件收口：牌架按锦囊首标签和目录陈列，单张锦囊用 Base UI Button 传递手势。
import {
  memo,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
  type RefObject,
} from "react";
import { Button } from "@base-ui/react/button";
import { JinnangCardDetail, MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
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
import { handRackGroups } from "./hand-rack-rows";
import { cardBlocked, useHandRackGesture } from "./use-hand-rack-gesture";
import { TESTIDS } from "./testids";
import "./hand-rack.css";
import "./stacked-hand.css";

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

export type RackInspection = {
  key: string;
  handIndex: number;
  cardId: string;
  unavailableReason?: string;
};

export interface HandRackPosition {
  key: string;
  group: number;
  handIndex: number;
}

export interface HandRackHandle {
  focusCard: (handIndex: number) => void;
}

interface HandRackProps {
  skillSwapUnavailable?: string;
  ref?: Ref<HandRackHandle>;
  memory?: RefObject<HandRackPosition | null>;
  scope?: string | null;
  suspended?: boolean;
  hand: readonly string[];
  playWindow?: HandPlayWindow;
  reaction?: HandReactionWindow;
  detailKey: string | null;
  onInspect: (inspection: RackInspection) => void;
}

interface RackActions {
  press: ReturnType<typeof useHandRackGesture>["press"];
  read: (index: number) => void;
}

const RackButton = memo(function RackButton({
  cardId,
  handIndex,
  index,
  first,
  state,
  disabled,
  selected,
  raised,
  glow,
  reason,
  measured,
  actions,
}: {
  cardId: string;
  handIndex: number;
  index: number;
  first: number;
  state: CardState;
  disabled: boolean;
  selected?: boolean;
  raised: boolean;
  glow: boolean;
  reason?: string;
  measured: boolean;
  actions: RefObject<RackActions>;
}) {
  const action = selected
    ? "取消选择"
    : reason !== undefined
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
      data-tap-target=""
      data-card-state={state}
      data-raised={raised || undefined}
      aria-label={`${cardId}，第 ${index + 1} 张`}
      aria-description={reason === undefined ? action : `${action}，${reason}`}
      aria-haspopup={selected === undefined ? "dialog" : undefined}
      aria-pressed={selected}
      className={"stacked-hand-card" + (glow ? " press-glow" : "")}
      onPointerDown={(event) => actions.current.press(event, index, first)}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        // 触屏在松手时完成。读屏激活没有触点，单独响应无触点点击。
        if (event.detail === 0 && !cardBlocked(event.currentTarget)) actions.current.read(index);
      }}
    >
      {measured && <RackFace cardId={cardId} />}
    </Button>
  );
});

function useHandRows(count: number, rackKey: string, index: number, preferredGroup: number) {
  const cardListRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; cardWidth: number } | null>(null);
  // 先测等宽按钮，首帧绘制前只为分排后实际可见的牌位挂载画心。
  const groups = useMemo(
    () =>
      size === null
        ? [[{ first: 0, count, pitch: 0 }]]
        : handRackGroups(count, size.width, size.cardWidth),
    [count, size],
  );
  const contains = ({ first, count }: { first: number; count: number }) =>
    first <= index && index < first + count;
  // 安全区变化后按原牌位重新定位，不沿用已经失效的组号。
  const group = groups[preferredGroup]?.some(contains)
    ? preferredGroup
    : groups.findIndex((rows) => rows.some(contains));
  const rows = count === 0 ? [] : groups[group];
  useLayoutEffect(() => {
    if (count === 0) return;
    const list = cardListRef.current!;
    const card = list.querySelector(".stacked-hand-card")!;
    const measure = () => {
      // 暂收和查阅时牌架仍挂载，等恢复布局再量。计算样式保留小数且不计抬牌变换。
      if (list.clientWidth === 0) return;
      const width = parseFloat(getComputedStyle(list).width);
      const cardWidth = parseFloat(getComputedStyle(card).width);
      if (!(width > 0 && cardWidth > 0)) throw new Error("手牌架缺少有效的内宽或牌宽");
      setSize((previous) =>
        previous !== null && previous.width === width && previous.cardWidth === cardWidth
          ? previous
          : { width, cardWidth },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    observer.observe(card);
    return () => observer.disconnect();
  }, [count, rackKey, rows]);
  return { cardListRef, groups, group, rows, size };
}

export const HandRack = memo(function HandRack({
  ref,
  memory,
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
  const displayedCards = order.map(({ cardId, handIndex }) => {
    const key = `${cardId}:${handIndex}`;
    const option = cardOptions.get(handIndex);
    if (playWindow !== undefined && !targeting && option?.id !== cardId)
      throw new Error(`手牌位置 ${handIndex} 的锦囊选项与 ${cardId} 不符`);
    const selected = selectedHandIndex === handIndex;
    const canRespond = responseSlots.has(handIndex);
    const state: CardState = targeting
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

    return { cardId, handIndex, key, option, state, selected, canRespond, unavailableReason };
  });

  // 切页时牌架会卸载。回来优先展示有效草选，未选时继续原组，新窗从首张可答牌读起。
  const [position, setPosition] = useState<HandRackPosition | null>(() =>
    selectedHandIndex != null || memory === undefined ? null : memory.current,
  );
  const saved = position?.key === rackKey ? position : null;
  const anchor = saved === null ? selectedHandIndex : saved.handIndex;
  const index =
    anchor == null
      ? responseSlots.size === 0
        ? 0
        : displayedCards.findIndex(({ canRespond }) => canRespond)
      : displayedCards.findIndex(({ handIndex }) => handIndex === anchor);
  if (index < 0) throw new Error(`手牌架找不到原牌位 ${anchor}`);
  const { cardListRef, groups, group, rows, size } = useHandRows(
    hand.length,
    rackKey,
    index,
    saved === null ? 0 : saved.group,
  );
  const focus = useRef<number | null>(null);
  const touched = useRef<number | null>(null);
  const locate = (handIndex: number, page: number) => {
    const next = { key: rackKey, group: page, handIndex };
    setPosition(next);
    if (memory !== undefined) memory.current = next;
  };
  useImperativeHandle(ref, () => ({
    focusCard(handIndex) {
      if (hand[handIndex] === undefined) throw new Error(`手牌架缺少手牌位置 ${handIndex}`);
      focus.current = handIndex;
      locate(handIndex, group);
    },
  }));
  useLayoutEffect(() => {
    const list = cardListRef.current;
    if (list === null) return;
    if (focus.current !== null) {
      const button = list.querySelector<HTMLButtonElement>(`[data-hand-index="${focus.current}"]`);
      if (button === null) throw new Error(`当前组缺少手牌位置 ${focus.current}`);
      button.focus({ preventScroll: true });
      focus.current = null;
    }
    // 触点已命中当前排。只在读屏、重排和恢复选择时请求滚动，避免松手强制布局。
    if (selectedHandIndex != null && !targeting && selectedHandIndex !== touched.current) {
      list
        .querySelector("[aria-pressed='true']")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    touched.current = null;
  }, [position, rows, selectedHandIndex, targeting]);
  const flip = (direction: -1 | 1) => {
    const next = group + direction;
    if (next < 0 || next >= groups.length) return;
    const { handIndex } = displayedCards[groups[next][0].first];
    focus.current = handIndex;
    locate(handIndex, next);
  };

  const activate = (index: number, kind: "tap" | "slide" | "inspect" | "read") => {
    const { cardId, handIndex, key, option, selected, canRespond, unavailableReason } =
      displayedCards[index];
    if (kind === "slide") focus.current = handIndex;
    if (kind === "tap" || kind === "slide") touched.current = handIndex;
    locate(handIndex, group);
    if (kind === "inspect" || (option === undefined && !canRespond)) {
      onInspect({ key, handIndex, cardId, unavailableReason });
      return;
    }
    if (kind === "slide" && selected) return;
    if (playWindow !== undefined && option !== undefined) {
      if (playWindow.canSelect) playWindow.onSelect(selected ? null : option);
    } else if (reaction !== undefined) reaction.onSelect(handIndex);
  };
  const gesture = useHandRackGesture(
    JSON.stringify([
      rackKey,
      size,
      group,
      suspended,
      playWindow?.canSelect,
      selectedHandIndex,
      detailKey,
    ]),
    activate,
    flip,
  );
  // 只有预览、草选或可用性变化的按钮需要更新。事件始终读取最近一次提交的牌序和授权。
  const currentActions: RackActions = {
    press: gesture.press,
    read: (index) => activate(index, "read"),
  };
  const actions = useRef(currentActions);
  useLayoutEffect(() => {
    actions.current = currentActions;
  });

  return (
    <section
      data-testid={reaction === undefined ? TESTIDS.jinnangRack : TESTIDS.reactionHand}
      aria-label="手牌架"
      className="stacked-hand"
    >
      {hand.length > 0 ? (
        <div
          key={rackKey}
          ref={cardListRef}
          {...gesture.events}
          data-testid={TESTIDS.jinnangHand}
          className="stacked-hand-cards"
          data-split={rows.length === 2 || undefined}
          data-grouped={groups.length > 1 || undefined}
        >
          {group > 0 && (
            <Button className="sr-only" onClick={() => flip(-1)}>
              上一组锦囊
            </Button>
          )}
          {rows.map(({ first, count, pitch }) => (
            <div
              key={first}
              className="stacked-hand-row"
              style={{ "--hand-pitch": `${pitch}px` } as CSSProperties}
            >
              {displayedCards.slice(first, first + count).map((card, column) => {
                const index = first + column;
                const preview = gesture.preview === index;
                return (
                  <RackButton
                    key={card.key}
                    cardId={card.cardId}
                    handIndex={card.handIndex}
                    index={index}
                    first={first}
                    state={card.state}
                    disabled={playWindow !== undefined && !playWindow.canSelect}
                    selected={
                      card.option !== undefined || card.canRespond ? card.selected : undefined
                    }
                    raised={gesture.preview === null ? card.selected : preview}
                    glow={(preview && gesture.charging) || detailKey === card.key}
                    reason={card.unavailableReason}
                    measured={size !== null}
                    actions={actions}
                  />
                );
              })}
            </div>
          ))}
          {groups.length > 1 && (
            <div className="hand-group-position" role="status">
              <span className="sr-only">
                锦囊第 {group + 1} 组，共 {groups.length} 组
              </span>
              <span
                aria-hidden="true"
                style={{
                  width: `${100 / groups.length}%`,
                  transform: `translateX(${group * 100}%)`,
                }}
              />
            </div>
          )}
          {group + 1 < groups.length && (
            <Button className="sr-only" onClick={() => flip(1)}>
              下一组锦囊
            </Button>
          )}
        </div>
      ) : (
        <p className="hand-rack-empty">暂无锦囊</p>
      )}
    </section>
  );
});
