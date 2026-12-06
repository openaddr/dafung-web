import type { CSSProperties } from "react";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import type { TreasureExplorationEvent } from "@app/fx/presentation";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import { MatchEventLine } from "./MatchPanel";
import { TESTIDS } from "./testids";
import "./treasure-exploration.css";

export function TreasureExploration({
  event,
  selfSeat,
  compact = false,
}: {
  event: TreasureExplorationEvent;
  selfSeat: number;
  compact?: boolean;
}) {
  const { seat, guohao, colorIndex, cityName, outcome } = event;
  if (compact) {
    return (
      <MatchEventLine
        colorIndex={colorIndex}
        title={`${guohao} 探宝 · ${cityName}`}
        detail={
          outcome.kind === "empty"
            ? "已无珍宝"
            : `${outcome.die} 点 · ${outcome.kind === "gained" ? "得宝" : "未得宝"}`
        }
      />
    );
  }
  const sealColors = {
    "--exploring-seat": rgba(playerColor(colorIndex)),
    "--exploring-seat-text": rgba(playerSealText(colorIndex)),
  } as CSSProperties;

  return (
    <section
      className="treasure-exploration"
      role="status"
      data-testid={TESTIDS.treasureExploration}
    >
      <header className="treasure-exploration-heading">
        <h2>
          <span className="treasure-exploration-seal" style={sealColors}>
            {guohao}
          </span>
          {seat === selfSeat ? "本席探宝" : "探宝"}
        </h2>
        <span>{cityName}</span>
      </header>
      {outcome.kind === "empty" ? (
        <p className="treasure-exploration-result">珍宝已被搜刮一空</p>
      ) : (
        <>
          <div className="treasure-exploration-detail">
            <TreasureCardFace treasure={outcome.treasure} />
            <span
              className="treasure-exploration-sign"
              role="img"
              aria-label={`骰点 ${outcome.die}`}
            >
              {SIGN_FACES[outcome.die - 1]}
            </span>
          </div>
          <p
            className="treasure-exploration-result"
            data-gained={outcome.kind === "gained" || undefined}
          >
            {outcome.kind === "gained" ? "获得珍宝" : "未得珍宝 · 放回牌堆底"}
          </p>
        </>
      )}
    </section>
  );
}
