import type { Board } from "@dafung/core/engine/board";
import { useFxStore } from "@app/fx/fxStore";
import {
  marchInspectionOf,
  sameMarchArrival,
  type ArrivalContext,
  type MarchArrival,
  type MarchReadout,
} from "@app/fx/presentation";
import type { GameSnapshot } from "@app/store/gameStore";
import { BroadcastStatus } from "./BroadcastLine";
import { MatchEventLine } from "./MatchPanel";

type MarchEnding = Pick<MarchArrival, "interceptedBy" | "capitalHalt">;

export function marchArrivalVerb({ interceptedBy, capitalHalt }: MarchEnding): string {
  return interceptedBy !== undefined ? "止步" : capitalHalt ? "驻跸" : "到达";
}

export function marchInterceptionText({
  interceptedBy,
}: Pick<MarchEnding, "interceptedBy">): string | null {
  if (interceptedBy === undefined) return null;
  return `${interceptedBy.guohao} 打出「${interceptedBy.cardId}」`;
}

function lastPassedDrawText({ passedDraws }: MarchReadout): string | null {
  const draw = passedDraws.at(-1);
  return draw === undefined ? null : `${draw.cityName} · 锦囊 +${draw.count}`;
}

function MarchStatus({ readout }: { readout: Exclude<MarchReadout, MarchArrival> }) {
  const { stage, die, walked } = readout;
  const draw = lastPassedDrawText(readout);
  return (
    <BroadcastStatus
      seat={readout}
      title={
        stage === "inspection"
          ? `暂停于${readout.cityName}`
          : readout.resuming
            ? "继续行军"
            : "正在行军"
      }
      secondary={stage === "inspection" ? (draw === null ? "待拦检" : `待拦检 · ${draw}`) : draw}
      figure={
        <>
          {walked} 格 ·{" "}
          <span role="img" aria-label={`掷骰 ${die} 点`}>
            骰 {die}
          </span>
        </>
      }
    />
  );
}

interface MarchPanelProps {
  snapshot: GameSnapshot;
  board: Board;
  /** 同一行军的落地抉择保留一行上下文。 */
  arrival?: ArrivalContext;
}

/** 顶部状态沿行军演出更新，拦检也可由当前摘要恢复。 */
export function MarchPanel({ snapshot, board, arrival }: MarchPanelProps) {
  const readout = useFxStore((s) => (arrival === undefined ? s.marchReadout : s.marchArrival));
  const inspection = arrival === undefined ? marchInspectionOf(snapshot) : null;
  const atInspection = inspection === null ? null : snapshot.players[inspection.seat];
  const approaching = useFxStore((s) => atInspection !== null && s.marching.has(atInspection.id));
  if (snapshot.phase !== "Playing") return null;
  if (arrival !== undefined) {
    if (readout?.stage !== "arrived" || !sameMarchArrival(readout, arrival)) return null;
    const detail =
      marchInterceptionText(readout) ??
      (readout.cards > 0 ? `摸 ${readout.cards} 张锦囊` : lastPassedDrawText(readout));
    return (
      <MatchEventLine
        colorIndex={readout.colorIndex}
        title={`${readout.guohao} ${marchArrivalVerb(readout)}${readout.cityName}`}
        detail={detail}
      />
    );
  }
  if (
    readout !== null &&
    readout.stage !== "arrived" &&
    (inspection === null || readout.turn === inspection.turn || approaching)
  )
    return <MarchStatus readout={readout} />;
  if (inspection !== null && atInspection !== null && !approaching) {
    return (
      <MarchStatus
        readout={{
          ...inspection,
          guohao: atInspection.guohao,
          colorIndex: atInspection.colorIndex,
          walked: board.forwardDistance(atInspection.position, inspection.tileIndex),
          passedDraws: [],
          stage: "inspection",
          cityName: board.at(inspection.tileIndex).name,
        }}
      />
    );
  }
  if (snapshot.turnPhase !== "Roll") return null;
  return <BroadcastStatus seat={snapshot.players[snapshot.activeIndex]} title="自动掷骰行军…" />;
}
