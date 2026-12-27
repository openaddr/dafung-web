import { useCallback, useRef, useState, type RefObject } from "react";
import type { Board } from "@dafung/core/engine/board";
import { hasOpenGameDialog } from "@app/hooks/dialog-stack";
import type { SeatView } from "@app/store/gameStore";
import { useBroadcastReading } from "./broadcast-reading";
import type { useGameDialogPeek } from "./dialog-peek";
import type { HandPlayWindow } from "./HandRack";
import type { useJinnangPlay } from "./jinnang-play";
import type { ResourceTab } from "./PileButtons";

/** 每个页签记住自己的阅读位置。目标段和技能草选分别保存，取消后回到原牌架。 */
export function useResourcePages(
  seatView: SeatView,
  board: Board,
  jinnang: ReturnType<typeof useJinnangPlay>,
  panelContent: RefObject<HTMLDivElement | null>,
  { peeking, readingSuspended }: ReturnType<typeof useGameDialogPeek>,
  {
    connDown,
    gameDialogOpen,
    canBroadcast,
  }: { connDown: boolean; gameDialogOpen: boolean; canBroadcast: boolean },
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
  const draftTab = jinnang?.action.skillCard === undefined ? "jinnang" : "skills";
  const resourceView =
    resourceTab === "jinnang" && jinnang?.action.targetCard !== undefined
      ? "jinnang-target"
      : resourceTab === "skills" && draftTab === "skills"
        ? "skill-draft"
        : resourceTab;
  const draftTargets = resourceTab === draftTab ? (jinnang?.targetStep ?? null) : null;
  const broadcastVisible = canBroadcast && resourceTab === "broadcast";
  const broadcastActive = broadcastVisible && !gameDialogOpen && !connDown;
  const broadcastReading = useBroadcastReading(panelContent, broadcastActive, snapshot, board);

  function scrollTop(source: string) {
    const viewport = panelContent.current;
    if (viewport === null) throw new Error(`${source}缺少右栏正文`);
    return viewport.scrollTop;
  }
  function changeResourceTab(tab: ResourceTab) {
    if (resourceView === "broadcast") broadcastReading.rememberScroll();
    else resourceOffsets.current.set(resourceView, scrollTop("资源入口"));
    setResource(tab);
  }
  const restoreScroll = useCallback(() => {
    if (resourceView === "broadcast") return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("资源页恢复缺少右栏正文");
    viewport.scrollTop = resourceOffsets.current.get(resourceView) ?? 0;
  }, [resourceView, panelContent]);

  const skillPlay: HandPlayWindow | undefined =
    jinnang === null
      ? undefined
      : {
          ...jinnang.hand,
          targeting: jinnang.action.targeting,
          onSelect: (option) => {
            resourceOffsets.current.set("skills", scrollTop("技能牌架"));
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
              const top = scrollTop("锦囊目标段");
              resourceOffsets.current.set("jinnang", top);
              resourceOffsets.current.set("jinnang-target", top);
            }
            const submitted = jinnang.action.onPlay();
            if (submitted && seatView.jinnang?.confirmAction === "selectCards")
              changeResourceTab("jinnang");
          },
        };

  const handReady =
    jinnang?.hand.canSelect === true &&
    (jinnang.hand.stratagem?.available === true ||
      jinnang.hand.options.some((option) => option.handIndex !== undefined && option.available));
  // 首次挂载已在出牌阶段时沿用恢复的视图，不重放本回合开场。
  const evaluatedTurn = useRef(snapshot.phase === "Playing" ? snapshot.turnNumber : null);
  const wasDisconnected = useRef(connDown);
  function openHandOnTurnStart() {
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
      !handReady ||
      jinnang.hand.selected !== null
    )
      return;
    broadcastReading.rememberScroll();
    setResource({ turn: snapshot.turnNumber });
  }

  return {
    resourceTab,
    changeResourceTab,
    restoreScroll,
    openHandOnTurnStart,
    broadcastVisible,
    broadcastActive,
    broadcastReading,
    draftTab,
    draftTargets,
    handReady,
    skillPlay,
    action,
  } as const;
}
