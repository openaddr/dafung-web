// 组件收口：牌架按实际牌位排列，单张锦囊用 Base UI Button 传递手势。
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import {
  JinnangCardDetail,
  MatchJinnangCardFace,
  TreasureCardFace,
} from "@app/components/card/JinnangCardFace";
import { heroDefOf } from "@app/components/card/HeroCardFace";
import { SkillCardFace } from "@app/components/card/SkillCardFace";
import { TreasureArt } from "@app/components/card/TreasureArt";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { useLongPress } from "@app/hooks/use-long-press";
import { useTapOrLongPress } from "@app/hooks/use-tap-or-long-press";
import { useIsNarrow } from "@app/hooks/use-media-query";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { getAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import type { HeroSlotRow } from "@dafung/core/engine/snapshot";
import type { TreasureDef } from "@dafung/core/engine/treasures";
import type { ReactionCardOption } from "@dafung/core/protocol/reaction-choices";
import type { SkillGlossaryTarget } from "./SkillGlossaryDialog";
import { JINNANG_WRONG_PHASE, jinnangUnavailableReason } from "./jinnang-play";
import { TESTIDS } from "./testids";
import "./hand-rack.css";
import "./stacked-hand.css";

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
        // 底件默认屏幕居中(fixed top-1/2 left-1/2 + translate 消费 --drag-x/y),
        // 两形态都改贴底:冲突组(top/translate-y/max-h 等)由 cn(twMerge)按后者覆盖;
        // 居中面板的 translate-y 改消费拖动变量(#674,缺省 0px = 原贴底)。
        // #708:壳夹高视口−64px、自身 overflow-hidden,滚动归体部 jinnang-detail-scroll。
        className={
          isNarrow
            ? // 窄屏:贴底全宽抽屉(上圆角 + 抓手上条,原型 .xiang-sheet 制式)
              "jinnang-detail-sheet inset-x-0 bottom-0 top-auto translate-x-0 translate-y-0 w-full max-w-full flex flex-col overflow-hidden max-h-[calc(100dvh-64px)] rounded-b-none rounded-t-[14px] px-5 pb-[calc(var(--safe-bottom)+16px)]"
            : // 较宽视口:底部居中面板(下缘让出安全区)
              "jinnang-detail-sheet bottom-[calc(var(--safe-bottom)+16px)] top-auto translate-y-[var(--drag-y,0px)] w-max max-w-[92vw] flex flex-col overflow-hidden max-h-[calc(100dvh-64px)] px-6 pb-5"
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
  state: CardState;
  selected: boolean;
  locked: boolean;
  detailOpen: boolean;
  onSelect?: () => void;
  onInspect: () => void;
}

function RackCard({
  cardId,
  handIndex,
  state,
  selected,
  locked,
  detailOpen,
  onSelect,
  onInspect,
}: RackCardProps) {
  const press = useLongPress();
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
  const stopPress = () => {
    press.cancel();
    stopCharging();
  };
  const showGlow = charging || (inspectedByHold && detailOpen);
  return (
    <Button
      type="button"
      disabled={locked}
      data-testid={TESTIDS.jinnangCard(cardId)}
      data-card-state={state}
      aria-label={`${cardId}，第 ${handIndex + 1} 张`}
      aria-pressed={state === "inspect" ? undefined : selected}
      className={"stacked-hand-card" + (showGlow ? " press-glow" : "")}
      onPointerDown={(event) => {
        if (!event.isPrimary) return;
        press.start(event, () => {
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
      onClick={() => {
        if (press.fired.current) {
          press.fired.current = false;
          return;
        }
        setInspectedByHold(false);
        if (onSelect !== undefined) onSelect();
        else onInspect();
      }}
    >
      <MatchJinnangCardFace cardId={cardId} />
    </Button>
  );
}

type SkillOption = ChoiceOption & { skillId: string; skillHeroId: string };

function SkillCard({
  option,
  slot,
  selected,
  locked,
  onSelect,
  onInspect,
}: {
  option: SkillOption;
  slot: HeroSlotRow;
  selected: boolean;
  locked: boolean;
  onSelect: (option: ChoiceOption | null) => void;
  onInspect: (target: SkillGlossaryTarget) => void;
}) {
  const tap = useTapOrLongPress({
    onTap: () => {
      if (option.available) onSelect(selected ? null : option);
    },
    onLongPress: selected ? () => onSelect(null) : null,
  });
  const { heroId, skillIds } = slot;
  return (
    <div className={`skill-rack-card ${selected ? "sel" : option.available ? "usable" : "off"}`}>
      <SkillCardFace
        heroId={heroId}
        skillId={option.skillId}
        className={option.available ? (selected ? "sel" : "") : "off"}
        inspectProps={{
          "data-testid": TESTIDS.skillCardInspect(heroId, option.skillId),
          "aria-label": `查看${option.label}技能详情`,
          onClick: () =>
            onInspect({
              heroId,
              poolSkillIds: heroDefOf(heroId).skillPool,
              skillIds,
              skillId: option.skillId,
            }),
        }}
        selectProps={{
          ...tap.props,
          "data-testid": TESTIDS.jinnangCard(option.id),
          "aria-label":
            !option.available && option.reason ? `${option.label}，${option.reason}` : option.label,
          "aria-pressed": option.available ? selected : undefined,
          "aria-disabled": !option.available || undefined,
          disabled: locked,
        }}
      >
        {!option.available && option.reason && <span className="reason">{option.reason}</span>}
      </SkillCardFace>
    </div>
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

export type RackInspection =
  | { kind: "jinnang"; key: string; cardId: string; unavailableReason?: string }
  | { kind: "skill"; target: SkillGlossaryTarget };

interface HandRackProps {
  hand: readonly string[];
  heroes: readonly HeroSlotRow[];
  playWindow?: HandPlayWindow;
  skillBooks: readonly TreasureDef[];
  onReadBook?: (bookId: string) => void;
  reaction?: HandReactionWindow;
  skillBanner?: ReactNode;
  bannerOnly?: boolean;
  detailKey: string | null;
  onInspect: (inspection: RackInspection) => void;
}

export const HandRack = memo(function HandRack({
  hand,
  heroes,
  playWindow,
  skillBooks,
  onReadBook,
  reaction,
  skillBanner,
  bannerOnly = false,
  detailKey,
  onInspect,
}: HandRackProps) {
  const targeting = playWindow?.targeting === true;
  const cardListRef = useRef<HTMLDivElement>(null);
  const selectedHandIndex =
    playWindow === undefined ? reaction?.selection?.handIndex : playWindow.selectedHandIndex;
  const spotlightOn = playWindow?.selected?.available === true && !targeting;
  useEffect(() => {
    useFxStore.getState().setSpotlight(spotlightOn);
    return () => useFxStore.getState().setSpotlight(false);
  }, [spotlightOn]);
  useLayoutEffect(() => {
    if (selectedHandIndex == null || targeting) return;
    cardListRef.current
      ?.querySelector(".stacked-hand-card[aria-pressed='true']")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedHandIndex, targeting]);

  const cardOptions = new Map<number, ChoiceOption>();
  const skills: SkillOption[] = [];
  if (playWindow !== undefined) {
    for (const option of playWindow.options) {
      if (isSkillOption(option)) {
        skills.push(option);
      } else {
        if (option.handIndex === undefined) throw new Error(`锦囊选项 ${option.id} 缺少手牌位置`);
        cardOptions.set(option.handIndex, option);
      }
    }
  }
  const cardCount = hand.length + skillBooks.length + skills.length;

  const select = (option: ChoiceOption | null) => {
    if (playWindow?.canSelect !== true) return;
    if (option !== null) getAudio().play("jinnangSelect");
    playWindow.onSelect(option);
  };

  const seenCards = new Map<string, number>();
  return (
    <section data-testid={TESTIDS.jinnangRack} aria-label="手牌架" className="stacked-hand">
      {skillBanner}
      {!bannerOnly &&
        (cardCount > 0 ? (
          <div
            ref={cardListRef}
            data-testid={TESTIDS.jinnangHand}
            className={cardCount > 3 ? "stacked-hand-cards overlapping" : "stacked-hand-cards"}
          >
            {hand.map((cardId, handIndex) => {
              const occurrence = seenCards.get(cardId) ?? 0;
              seenCards.set(cardId, occurrence + 1);
              const key = `${cardId}:${occurrence}`;
              const option = cardOptions.get(handIndex);
              if (playWindow !== undefined && !targeting && option?.id !== cardId)
                throw new Error(`手牌位置 ${handIndex} 的锦囊选项与 ${cardId} 不符`);
              const reactive = reaction?.playable.some(
                (entry) => entry.handIndex === handIndex && entry.cardId === cardId,
              );
              const selected = selectedHandIndex === handIndex;
              const state = targeting
                ? "target"
                : option !== undefined
                  ? option.available
                    ? "available"
                    : "unavailable"
                  : reactive
                    ? "reaction"
                    : "inspect";
              const unavailableReason =
                state === "inspect"
                  ? JINNANG_WRONG_PHASE
                  : option !== undefined && !option.available
                    ? jinnangUnavailableReason(option)
                    : undefined;
              let onPick: (() => void) | undefined;
              if (option !== undefined) onPick = () => select(selected ? null : option);
              else if (reactive && reaction !== undefined)
                onPick = () => reaction.onSelect(handIndex);
              return (
                <RackCard
                  key={key}
                  cardId={cardId}
                  handIndex={handIndex}
                  state={state}
                  selected={selected}
                  locked={playWindow !== undefined && !playWindow.canSelect}
                  detailOpen={detailKey === key}
                  onSelect={onPick}
                  onInspect={() => onInspect({ kind: "jinnang", key, cardId, unavailableReason })}
                />
              );
            })}
            {skillBooks.map((book, index) => (
              <Button
                key={`${book.id}:${index}`}
                type="button"
                data-testid={TESTIDS.bookUse(book.id)}
                aria-label={`研读${book.name}`}
                aria-haspopup="dialog"
                className="book-rack-card"
                disabled={onReadBook === undefined}
                onClick={
                  onReadBook &&
                  (() => {
                    getAudio().play("jinnangSelect");
                    onReadBook(book.id);
                  })
                }
              >
                <TreasureCardFace
                  name={book.name}
                  level={book.level}
                  desc={book.desc}
                  art={<TreasureArt treasure={book} />}
                />
              </Button>
            ))}
            {skills.map((option) => {
              const slot = heroes.find(({ heroId }) => heroId === option.skillHeroId);
              if (slot === undefined) throw new Error(`出牌技能卡缺少名将 ${option.skillHeroId}`);
              return (
                <SkillCard
                  key={option.id}
                  option={option}
                  slot={slot}
                  selected={playWindow?.selected?.id === option.id}
                  locked={playWindow?.canSelect !== true}
                  onSelect={select}
                  onInspect={(target) => onInspect({ kind: "skill", target })}
                />
              );
            })}
          </div>
        ) : (
          <p className="hand-rack-empty">暂无锦囊</p>
        ))}
    </section>
  );
});
