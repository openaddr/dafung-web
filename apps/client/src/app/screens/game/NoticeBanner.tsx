import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { getControllerContext } from "@app/controllers/registry";
import { useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import type { PublicCard, PublicCardTable } from "@app/fx/public-cards";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { GameSnapshot, SnapshotPlayer } from "@app/store/gameStore";
import { TESTIDS } from "./testids";
import { WaitingBar, type WaitingBarProps } from "./WaitingBar";
import "./notice-banner.css";

function PublicCardFace({
  card,
  role,
  frame,
  reducedMotion,
}: {
  card: PublicCard;
  role: "root" | "countered" | "response";
  frame: PublicCardsFx | null;
  reducedMotion: boolean;
}) {
  const target = useRef<HTMLDivElement>(null);
  const entering = frame?.enter === role && !frame.leaving && !reducedMotion ? frame : null;
  const [flight, setFlight] = useState<{ id: number; style: CSSProperties } | null>(null);
  useLayoutEffect(() => {
    if (entering === null) return;
    const end = target.current;
    const seatCash = document.querySelector(`[data-testid="${TESTIDS.seatCash(card.seat)}"]`);
    const origin = seatCash?.closest(".seat")?.querySelector(".pseal");
    if (origin == null || end === null) throw new Error(`亮牌缺少席位 ${card.seat} 或牌面锚点`);
    const from = origin.getBoundingClientRect();
    const to = end.getBoundingClientRect();
    setFlight({
      id: entering.id,
      style: {
        left: to.x + (to.width - end.offsetWidth) / 2,
        top: to.y + (to.height - end.offsetHeight) / 2,
        "--match-card-width": `${end.offsetWidth}px`,
        "--public-card-from-x": `${from.x + from.width / 2 - to.x - to.width / 2}px`,
        "--public-card-from-y": `${from.y + from.height / 2 - to.y - to.height / 2}px`,
        animationDuration: `${entering.enterMs}ms`,
      } as CSSProperties,
    });
  }, [entering, card.seat]);
  const flying = flight !== null && flight.id === entering?.id;
  return (
    <div className="public-card-face" data-card-role={role} ref={target} aria-hidden>
      <MatchJinnangCardFace
        cardId={card.cardId}
        style={{ visibility: flying ? "hidden" : "visible" }}
      />
      {flying &&
        createPortal(
          <div
            className="public-card-flight"
            data-card-role={role}
            aria-hidden
            style={flight.style}
            onAnimationEnd={() => setFlight(null)}
          >
            <MatchJinnangCardFace cardId={card.cardId} />
          </div>,
          document.body,
        )}
    </div>
  );
}

function PublicCardsNotice({
  table,
  frame,
  snapshot,
}: {
  table: PublicCardTable;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const player = (seat: number): SnapshotPlayer => snapshot.players[seat];
  const cityName = (tileIndex: number): string => {
    const context = getControllerContext();
    if (context === null) throw new Error("亮牌缺少对局地图");
    return context.board.at(tileIndex).name;
  };
  const root = table.kind === "jinnang" ? table.root : null;
  const countered = table.kind === "jinnang" ? table.countered : null;
  const { response } = table;
  const responder = response === null ? null : player(response.seat);
  const actor =
    table.kind === "inspection" ? (responder ?? player(table.moverSeat)) : player(table.root.seat);
  const seal = playerSealPaint(actor.colorIndex);
  let title: string;
  let scope: string | null;
  let status: string | null;
  if (table.kind === "inspection") {
    const city = cityName(table.tileIndex);
    title = response === null ? `途经「${city}」` : response.cardId;
    scope = response === null ? null : `${player(table.moverSeat).guohao}行军 · ${city}`;
    status = {
      waiting: "等待拦检响应",
      dueling: "拦检拼点",
      stopped: `止步于${city}`,
      tie: "拼点打平 · 继续行军",
      escaped: "拦检失败 · 继续行军",
    }[table.stage];
  } else {
    title = table.root.cardId;
    const { targets } = table;
    const domain = jinnangCardOf(table.root.cardId).targetDomain;
    if (targets.kind === "city")
      scope =
        targets.ids.length === 0 ? "无受击城" : `范围 ${targets.ids.map(cityName).join("、")}`;
    else if (domain === "all-others") scope = `影响 ${targets.ids.length} 席`;
    else if (domain === "self") scope = "自身";
    else scope = `目标 ${targets.ids.map((seat) => player(seat).guohao).join("、")}`;
    const reply = responder === null ? "" : `${responder.guohao} · `;
    const action = countered === null ? "识破" : "反识破";
    const stands = table.negatesRoot ? "原计作废" : "原计恢复";
    status = {
      waiting: responder === null ? "等待响应" : `${reply}${action} · 等待反识破，站住则${stands}`,
      settling: responder === null ? "结算中" : `${reply}${action}`,
      played: null,
      voided: `${reply}${action} · 整张作废`,
      failed: `${reply}${action} · 此计落空`,
      restored: `${reply}反识破 · 原计恢复生效`,
    }[table.stage];
  }
  return (
    <div
      className="public-card-table"
      data-stage={table.stage}
      data-leaving={frame?.leaving === true}
      style={{ animationDuration: frame?.leaving === true ? `${frame.exitMs}ms` : undefined }}
    >
      {root !== null && (
        <PublicCardFace
          key="root"
          card={root}
          role="root"
          frame={frame}
          reducedMotion={reducedMotion}
        />
      )}
      {countered !== null && (
        <PublicCardFace
          key="countered"
          card={countered}
          role="countered"
          frame={frame}
          reducedMotion={reducedMotion}
        />
      )}
      {response !== null && (
        <PublicCardFace
          key="response"
          card={response}
          role="response"
          frame={frame}
          reducedMotion={reducedMotion}
        />
      )}
      <div className="public-card-brief">
        <strong>
          <span
            className="public-card-seat"
            style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
          >
            {actor.guohao}
          </span>
          {title}
        </strong>
        {scope !== null && <span>{scope}</span>}
        {status !== null && <span className="public-card-status">{status}</span>}
      </div>
    </div>
  );
}

/** 沙盘的临时知会和常驻掷骰锚点。回合身份与轮次由顶栏显示。 */
export function NoticeBanner({
  table,
  frame,
  ...props
}: WaitingBarProps & { table: PublicCardTable | null; frame: PublicCardsFx | null }) {
  const notice = useFxStore((s) => s.notice);
  const marchInProgress = useFxStore(
    (s) => s.marchReadout !== null && s.marchReadout.stage !== "arrived",
  );
  return (
    <div className="notice-slot" data-testid={TESTIDS.noticeBanner}>
      {notice === null && table === null && !marchInProgress && <WaitingBar {...props} />}
      <div className="public-card-slot" aria-live="polite" aria-atomic="true">
        {table !== null && (
          <PublicCardsNotice table={table} frame={frame} snapshot={props.snapshot} />
        )}
      </div>
      {notice?.kind === "halt" && (
        <div
          key={notice.id}
          className="fx-halt-banner"
          style={{ ["--player-color" as string]: notice.color }}
        >
          <span className="fx-halt-title">驻跸</span>
          <span className="fx-halt-sub">
            【{notice.guohao}】入「{notice.cityName}」·补给入帐
          </span>
        </div>
      )}
      <div className="dice-sign-anchor" data-testid={TESTIDS.diceSignAnchor} />
    </div>
  );
}
