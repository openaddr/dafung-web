import type { Board } from "@dafung/core/engine/board";
import { skillById } from "@dafung/core/engine/skills";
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
import "./march-progress.css";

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

export function arrivalGain(cards: number, supply?: number): string | null {
  const gains: string[] = [];
  if (cards > 0) gains.push(`摸 ${cards} 张锦囊`);
  if (supply !== undefined) gains.push(`补给 +${supply}`);
  return gains.length === 0 ? null : gains.join(" · ");
}

export function MarchProgress({ readout }: { readout: MarchReadout }) {
  const { die, walked, totalSteps, bonuses } = readout;
  return (
    <span className="march-progress">
      <span className="march-numbers">
        <span role="img" aria-label={`掷骰 ${die} 点`}>
          骰 {die}
        </span>
        {totalSteps > die && <span className="text-gold-bright">+{totalSteps - die}</span>}
        <span role="img" aria-label={`已走 ${walked} 格，计划 ${totalSteps} 格`}>
          {walked}/{totalSteps}
        </span>
      </span>
      {bonuses && (
        <span className="march-bonuses">
          {bonuses
            .map((bonus) => {
              const name = bonus.kind === "jinnang" ? bonus.cardId : skillById(bonus.skillId).name;
              return bonus.steps === totalSteps - die ? name : `${name}+${bonus.steps}`;
            })
            .join(" ")}
        </span>
      )}
    </span>
  );
}

function MarchStatus({ readout }: { readout: MarchReadout }) {
  const { stage } = readout;
  const draw = lastPassedDrawText(readout);
  const supply = useFxStore(({ pendingSupplies }) =>
    stage === "arrived" && readout.supply && !pendingSupplies.includes(readout.supply)
      ? readout.supply.amount
      : undefined,
  );
  const detail =
    stage === "arrived"
      ? (marchInterceptionText(readout) ?? arrivalGain(readout.cards, supply) ?? draw)
      : stage === "inspection"
        ? draw === null
          ? "待拦检"
          : `待拦检 · ${draw}`
        : draw;
  return (
    <BroadcastStatus
      seat={readout}
      title={
        stage === "arrived"
          ? `${marchArrivalVerb(readout)}${readout.cityName}`
          : stage === "inspection"
            ? `暂停于${readout.cityName}`
            : readout.approach.length > 0
              ? "继续行军"
              : "正在行军"
      }
      secondary={detail}
      figure={<MarchProgress readout={readout} />}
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
  if (arrival !== undefined) {
    if (readout?.stage !== "arrived" || !sameMarchArrival(readout, arrival)) return null;
    const detail =
      marchInterceptionText(readout) ??
      (readout.cards > 0 ? `摸 ${readout.cards} 张锦囊` : lastPassedDrawText(readout));
    return (
      <MatchEventLine
        colorIndex={readout.colorIndex}
        title={`${readout.guohao} ${marchArrivalVerb(readout)}${readout.cityName}`}
        detail={
          <>
            <MarchProgress readout={readout} />
            {detail !== null && ` · ${detail}`}
          </>
        }
      />
    );
  }
  if (
    readout !== null &&
    readout.stage !== "restored" &&
    (readout.stage !== "arrived" || inspection === null) &&
    (inspection === null || readout.turn === inspection.turn || approaching)
  )
    return <MarchStatus readout={readout} />;
  if (inspection !== null && atInspection !== null && !approaching) {
    return (
      <MarchStatus
        readout={{
          ...inspection,
          origin: board.positionOf(atInspection.position),
          guohao: atInspection.guohao,
          colorIndex: atInspection.colorIndex,
          passedDraws: [],
          stage: "inspection",
          cityName: board.at(inspection.tileIndex).name,
        }}
      />
    );
  }
  return null;
}
