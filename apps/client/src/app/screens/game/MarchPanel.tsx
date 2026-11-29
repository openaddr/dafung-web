import type { CSSProperties } from "react";
import type { Board } from "@dafung/core/engine/board";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import {
  marchInspectionOf,
  sameMarchArrival,
  type ArrivalContext,
  type MarchArrival,
  type MarchReadout,
} from "@app/fx/presentation";
import type { GameSnapshot } from "@app/store/gameStore";
import { MatchEventLine } from "./MatchPanel";
import "./march-panel.css";

function arrivalTitle({ guohao, cityName, interceptedBy, capitalHalt }: MarchArrival): string {
  const verb = interceptedBy !== undefined ? "止步" : capitalHalt ? "驻跸" : "到达";
  return `${guohao} ${verb}${cityName}`;
}

function interceptionText({ interceptedBy }: MarchArrival): string | null {
  if (interceptedBy === undefined) return null;
  return `${interceptedBy.guohao} 打出「${interceptedBy.cardId}」`;
}

function lastPassedDrawText({ passedDraws }: MarchReadout): string | null {
  const draw = passedDraws.at(-1);
  return draw === undefined ? null : `${draw.cityName} · 锦囊 +${draw.count}`;
}

function MarchReport({ readout, compact }: { readout: MarchReadout; compact: boolean }) {
  const { stage, guohao, die, colorIndex, walked, passedDraws } = readout;
  let title: string;
  let detail: string;
  switch (stage) {
    case "moving":
      title = `${guohao} ${readout.resuming ? "继续行军" : "正在行军"}`;
      detail = "";
      break;
    case "inspection":
      title = `${guohao} 暂停于${readout.cityName}`;
      detail = "待拦检";
      break;
    case "arrived":
      title = arrivalTitle(readout);
      detail = interceptionText(readout) ?? (readout.capitalHalt ? "都城必停" : "");
      break;
  }
  if (compact) {
    return (
      <MatchEventLine
        colorIndex={colorIndex}
        title={title}
        detail={
          <>
            {detail && `${detail} · `}
            <span role="img" aria-label={`掷骰 ${die} 点`}>
              {SIGN_FACES[die - 1]}
            </span>
            {` · ${lastPassedDrawText(readout) ?? `${walked} 格`}`}
          </>
        }
      />
    );
  }
  return (
    <div
      className="march-panel"
      style={{ "--march-seat": rgba(playerColor(colorIndex)) } as CSSProperties}
    >
      <div>
        <p className="march-title" role="status">
          {title}
        </p>
        <p className="march-detail">
          已行 {walked} 格{detail && ` · ${detail}`}
        </p>
      </div>
      <span className="march-die" role="img" aria-label={`掷骰 ${die} 点`}>
        {SIGN_FACES[die - 1]}
      </span>
      {passedDraws.length > 0 && (
        <ul className="march-draws" aria-label="途经己城">
          {passedDraws.map(({ tileIndex, cityName, count }) => (
            <li key={tileIndex}>
              <span>{cityName}</span>
              <span className="march-draw-count">锦囊 +{count}</span>
            </li>
          ))}
        </ul>
      )}
      {stage === "arrived" && readout.cards > 0 && (
        <div className="march-arrival-draw march-detail">摸 {readout.cards} 张锦囊</div>
      )}
    </div>
  );
}

interface MarchPanelProps {
  snapshot: GameSnapshot;
  board: Board;
  /** 同一行军的落地抉择只保留一行上下文。 */
  arrival?: ArrivalContext;
  arrivalDetail?: string;
  compact?: boolean;
}

/** 播放和吸附均消费实际行军事件，恢复中的拦检可直接从当前摘要读出。 */
export function MarchPanel({
  snapshot,
  board,
  arrival,
  arrivalDetail,
  compact = false,
}: MarchPanelProps) {
  const readout = useFxStore((s) => (arrival === undefined ? s.marchReadout : s.marchArrival));
  const inspection = arrival === undefined ? marchInspectionOf(snapshot) : null;
  const atInspection = inspection === null ? null : snapshot.players[inspection.seat];
  const approaching = useFxStore((s) => atInspection !== null && s.marching.has(atInspection.id));
  if (snapshot.phase !== "Playing") return null;
  if (arrival !== undefined) {
    if (readout?.stage !== "arrived" || !sameMarchArrival(readout, arrival)) return null;
    const detail =
      arrivalDetail ??
      interceptionText(readout) ??
      (readout.cards > 0 ? `摸 ${readout.cards} 张锦囊` : lastPassedDrawText(readout));
    return (
      <MatchEventLine
        colorIndex={readout.colorIndex}
        title={arrivalTitle(readout)}
        detail={detail}
      />
    );
  }
  if (readout !== null && (inspection === null || readout.turn === inspection.turn || approaching))
    return <MarchReport readout={readout} compact={compact} />;
  if (inspection !== null && atInspection !== null && !approaching) {
    return (
      <MarchReport
        compact={compact}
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
  if (compact || snapshot.turnPhase !== "Roll") return null;
  const actor = snapshot.players[snapshot.activeIndex];
  return (
    <div
      className="march-panel"
      style={{ "--march-seat": rgba(playerColor(actor.colorIndex)) } as CSSProperties}
    >
      <p className="march-title" role="status">
        {actor.guohao} 自动掷骰行军…
      </p>
    </div>
  );
}
