import type { CSSProperties } from "react";
import type { Board } from "@dafung/core/engine/board";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import { formatMoney } from "@dafung/core/engine/money";
import { playerColor, rgba } from "@dafung/core/engine/theme";
import { useFxStore } from "@app/fx/fxStore";
import { marchInspectionOf, type MarchReadout } from "@app/fx/presentation";
import type { GameSnapshot } from "@app/store/gameStore";
import "./march-panel.css";

const CONTINUE_TEXT = { tie: "拦检平局，继续行军", escaped: "拦检落败，继续行军" };

function MarchReport({ readout }: { readout: MarchReadout }) {
  const { stage, guohao, die, colorIndex } = readout;
  let title: string;
  let detail: string;
  switch (stage) {
    case "moving":
      title = `${guohao} 正在行军`;
      detail = readout.duel === null ? `已行 ${readout.walked} 格` : CONTINUE_TEXT[readout.duel];
      break;
    case "inspection":
      title = `${guohao} 暂停于${readout.cityName}`;
      detail = "待拦检";
      break;
    case "arrived":
      title = `${guohao} ${readout.duel === "stopped" ? "止步" : "到达"}${readout.cityName}`;
      detail =
        readout.duel === "stopped"
          ? "拦检成功"
          : readout.capitalHalt
            ? "都城必停"
            : readout.duel === null
              ? ""
              : CONTINUE_TEXT[readout.duel];
      break;
  }
  return (
    <div
      className="march-panel"
      style={{ "--march-seat": rgba(playerColor(colorIndex)) } as CSSProperties}
    >
      <p className="march-title" role="status">
        {title}
      </p>
      <span className="march-die" role="img" aria-label={`掷骰 ${die} 点`}>
        {SIGN_FACES[die - 1]}
      </span>
      {detail && <p className="march-detail">{detail}</p>}
      {stage === "arrived" && (readout.supply > 0 || readout.cards > 0) && (
        <div className="march-detail">
          {readout.supply > 0 && <p>都城补给 +{formatMoney(readout.supply)} 两</p>}
          {readout.cards > 0 && <p>摸 {readout.cards} 张锦囊</p>}
        </div>
      )}
    </div>
  );
}

/** 播放和吸附均消费实际行军事件，恢复中的拦检可直接从当前摘要读出。 */
export function MarchPanel({ snapshot, board }: { snapshot: GameSnapshot; board: Board }) {
  const readout = useFxStore((s) => s.marchReadout);
  const inspection = marchInspectionOf(snapshot);
  const atInspection = inspection === null ? null : snapshot.players[inspection.seat];
  const approaching = useFxStore((s) => atInspection !== null && s.marching.has(atInspection.id));
  if (snapshot.phase !== "Playing") return null;
  if (
    readout !== null &&
    (inspection === null || readout.turn === inspection.turn || approaching)
  ) {
    return <MarchReport readout={readout} />;
  }
  if (inspection !== null && atInspection !== null && !approaching) {
    return (
      <MarchReport
        readout={{
          ...inspection,
          guohao: atInspection.guohao,
          colorIndex: atInspection.colorIndex,
          stage: "inspection",
          cityName: board.at(inspection.tileIndex).name,
        }}
      />
    );
  }
  if (snapshot.turnPhase !== "Roll") return null;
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
