import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import { hasOpenGameDialog } from "@app/hooks/dialog-stack";
import type { GameSnapshot } from "@app/store/gameStore";
import type { useBroadcastReading } from "./broadcast-reading";
import type { useGameDialogPeek } from "./dialog-peek";
import type { HandPlayWindow } from "./HandRack";
import type { useJinnangPlay } from "./jinnang-play";
import type { ResourceTab } from "./PileButtons";

type Play = ReturnType<typeof useJinnangPlay>;

/** 每个页签记住自己的阅读位置。目标段和技能草选分别保存，取消后回到原牌架。 */
export function useResourcePages(
  seatView: SeatInteractionView<GameSnapshot>,
  jinnang: Play,
  panelContent: RefObject<HTMLDivElement | null>,
) {
  const { snapshot } = seatView;
  // 手动切页保持到下次选择。仅自动打开的锦囊页随本次掷骰退回播报。
  const [resource, setResource] = useState<ResourceTab | { turn: number }>("broadcast");
  const resourceTab =
    typeof resource === "string"
      ? resource
      : resource.turn === snapshot.turnNumber &&
          (snapshot.turnPhase === "AwaitingJinnang" ||
            snapshot.turnPhase === "AwaitingSkillSwap" ||
            (snapshot.turnPhase === "AwaitingReaction" &&
              snapshot.pendingReaction?.view.kind !== "march"))
        ? "jinnang"
        : "broadcast";
  const resourceOffsets = useRef(new Map<ResourceTab | "jinnang-target" | "skill-draft", number>());
  const draftTab: "jinnang" | "skills" =
    jinnang?.action.skillCard === undefined ? "jinnang" : "skills";
  const targetingJinnang = jinnang?.action.targetCard !== undefined;
  const resourceView =
    targetingJinnang && resourceTab === "jinnang"
      ? "jinnang-target"
      : resourceTab === "skills" && jinnang?.action.skillCard !== undefined
        ? "skill-draft"
        : resourceTab;
  const draftTargets = resourceTab === draftTab ? (jinnang?.targetStep ?? null) : null;

  const skillPlay: HandPlayWindow | undefined =
    jinnang === null
      ? undefined
      : {
          ...jinnang.hand,
          onSelect: (option) => {
            const viewport = panelContent.current;
            if (viewport === null) throw new Error("技能牌架缺少右栏正文");
            resourceOffsets.current.set("skills", viewport.scrollTop);
            resourceOffsets.current.delete("skill-draft");
            jinnang.hand.onSelect(option);
          },
        };
  const action =
    jinnang === null
      ? null
      : {
          ...jinnang.action,
          onPlay() {
            if (resourceView === "jinnang" && seatView.jinnang?.confirmAction === "selectTargets") {
              const viewport = panelContent.current;
              if (viewport === null) throw new Error("锦囊目标段缺少右栏正文");
              resourceOffsets.current.set("jinnang", viewport.scrollTop);
              resourceOffsets.current.set("jinnang-target", viewport.scrollTop);
            }
            jinnang.action.onPlay();
          },
        };
  return {
    resourceTab,
    draftTab,
    draftTargets,
    skillPlay,
    action,
    navigation: { panelContent, resourceView, resourceOffsets, setResource },
  } as const;
}

/** 播报与查阅完成恢复后再判断是否自动开架，每个实际回合只判断一次。 */
export function useResourceNavigation(
  {
    panelContent,
    resourceView,
    resourceOffsets,
    setResource,
  }: ReturnType<typeof useResourcePages>["navigation"],
  snapshot: GameSnapshot,
  jinnang: Play,
  broadcastReading: ReturnType<typeof useBroadcastReading>,
  { peeking, readingSuspended }: ReturnType<typeof useGameDialogPeek>,
  {
    connDown,
    gameDialogOpen,
    broadcastActive,
  }: { connDown: boolean; gameDialogOpen: boolean; broadcastActive: boolean },
) {
  const rememberBroadcastScroll = broadcastReading.rememberScroll;
  const changeResourceTab = (tab: ResourceTab) => {
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("资源入口缺少右栏正文");
    if (resourceView === "broadcast") rememberBroadcastScroll();
    else resourceOffsets.current.set(resourceView, viewport.scrollTop);
    setResource(tab);
  };
  useLayoutEffect(() => {
    if (resourceView === "broadcast") return;
    const viewport = panelContent.current;
    if (viewport !== null) viewport.scrollTop = resourceOffsets.current.get(resourceView) ?? 0;
  }, [resourceView, panelContent, resourceOffsets]);
  const usableCard =
    jinnang?.hand.options.some((option) => option.handIndex !== undefined && option.available) ===
    true;
  const handReady = jinnang?.hand.canSelect === true && usableCard;
  // 首次挂载已在出牌阶段时沿用恢复的视图，不重放本回合开场。
  const evaluatedTurn = useRef(snapshot.phase === "Playing" ? snapshot.turnNumber : null);
  const wasDisconnected = useRef(connDown);
  useLayoutEffect(() => {
    // 校准摘要可能在撤下遮罩的同一拍交付断线期间开始的新回合。
    if (connDown || wasDisconnected.current) {
      wasDisconnected.current = connDown;
      if (snapshot.phase === "Playing") evaluatedTurn.current = snapshot.turnNumber;
      return;
    }
    if (evaluatedTurn.current === snapshot.turnNumber || !jinnang?.hand.canSelect) return;
    // 出牌授权可与前一抉择卸载同拍到达。先恢复原查阅，按提交后的弹层栈判断一次。
    if (readingSuspended || gameDialogOpen !== hasOpenGameDialog()) return;
    evaluatedTurn.current = snapshot.turnNumber;
    if (
      !broadcastActive ||
      broadcastReading.reading ||
      peeking ||
      !usableCard ||
      jinnang.hand.selected !== null
    )
      return;
    rememberBroadcastScroll();
    setResource({ turn: snapshot.turnNumber });
  }, [
    connDown,
    snapshot.phase,
    snapshot.turnNumber,
    jinnang?.hand.canSelect,
    jinnang?.hand.selected,
    readingSuspended,
    gameDialogOpen,
    broadcastActive,
    broadcastReading.reading,
    peeking,
    usableCard,
    rememberBroadcastScroll,
    setResource,
  ]);

  return { changeResourceTab, handReady };
}
