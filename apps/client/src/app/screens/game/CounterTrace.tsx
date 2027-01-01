import type { Board } from "@dafung/core/engine/board";
import { formatMoney } from "@dafung/core/engine/money";
import type { JinnangReactionView } from "@dafung/core/engine/reaction-window";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { JINNANG_VERDICT } from "@app/fx/broadcast-notice";
import { counterLinkText } from "@app/fx/counter-chain";
import type { JinnangPublicCards, previousCard } from "@app/fx/public-cards";
import type { GameSnapshot } from "@app/store/gameStore";
import { MatchSeal } from "./MatchHeading";

type Previous = NonNullable<ReturnType<typeof previousCard>>;
type CounterBoard = { players: GameSnapshot["players"]; board: Board };
type Targets = JinnangReactionView["targets"];

function targetLabel({ players, board }: CounterBoard, targets: Targets) {
  if (targets.kind === "seat")
    return "原计目标" + targets.ids.map((seat) => players[seat].guohao).join("、");
  const cities = targets.ids.map((tile) => board.at(tile).name).join("、");
  return targets.fireWall
    ? `火源${board.at(targets.fireWall.sourceTileIndex).name}，受击范围${cities}`
    : "原计目标" + cities;
}

/** 整张牌共用一条指向。多席只在旧牌收成席色和总数，完整范围仍可读屏。 */
function TargetMarks({
  players,
  board,
  targets,
  compact,
}: CounterBoard & { targets: Targets; compact?: boolean }) {
  const { ids } = targets;
  if (targets.kind === "city") {
    if (!targets.fireWall) return board.at(ids[0]).name;
    const source = board.at(targets.fireWall.sourceTileIndex).name;
    return (
      <>
        {source}
        {(!compact || source.length <= 2) && (
          <svg width={compact ? "1em" : 15} height="14" viewBox="0 0 16 14" fill="currentColor">
            <path d="M1 2h3v3h2V2h4v3h2V2h3v11h-5V9a2 2 0 0 0-4 0v4H1Z" />
          </svg>
        )}
        <span className="counter-city-count">{ids.length}</span>
      </>
    );
  }
  if (!compact || ids.length <= 2)
    return ids.map((seat) => <MatchSeal key={seat} player={players[seat]} />);
  return (
    <>
      {ids.map((seat) => (
        <i
          key={seat}
          style={{ backgroundColor: rgba(playerSealPaint(players[seat].colorIndex).fill) }}
        />
      ))}
      {ids.length}
    </>
  );
}

export function CounterTargets({
  players,
  board,
  table: { targets, stage, negatesRoot },
  levy,
}: CounterBoard & { table: JinnangPublicCards; levy?: number }) {
  const cut = stage === "voided" || stage === "failed";
  const held = (stage === "waiting" || stage === "settling") && negatesRoot;
  return (
    <div
      className="counter-targets"
      role="img"
      aria-label={targetLabel({ players, board }, targets)}
    >
      <svg className="counter-direction" viewBox="0 0 20 18" width="20" height="18" aria-hidden>
        <path className="counter-path" d={cut || held ? "M3 0v7q0 5 5 5h1" : "M3 0v7q0 5 5 5h9"} />
        <path d={cut ? "M10 8l8 8m0-8-8 8" : held ? "M12 7v10M16 7v10" : "m13 8 5 4-5 4"} />
      </svg>
      <TargetMarks players={players} board={board} targets={targets} />
      {levy !== undefined && <LevyAmount amount={levy} />}
    </div>
  );
}

/** 虚圈的零表示已经结算。没有金额时留空，不能挂在作废印或待答的原牌上。 */
export function LevyAmount({ amount }: { amount: number }) {
  return (
    <span className="levy-amount" data-zero={amount === 0 || undefined} aria-hidden>
      {formatMoney(amount)}
    </span>
  );
}

/** 同名再出时保留上一张原牌与终印。旧牌不参加入叠、读秒和点按。 */
export function PreviousCard({
  previous: { root, chain, targets, levy },
  players,
  board,
}: CounterBoard & { previous: Previous }) {
  const source = players[root.seat];
  const last = chain && chain.links.at(-1)!.card;
  const verdict = chain?.verdict;
  const label = [
    `上一计，${source.guohao}打出${root.cardId}`,
    targetLabel({ players, board }, targets),
    ...(chain ? chain.links.map((link) => counterLinkText(link, players)) : []),
    ...(verdict ? [JINNANG_VERDICT[verdict]] : []),
    ...(levy === undefined ? [] : [`实收 ${formatMoney(levy)}`]),
  ].join("，");
  return (
    <div className="previous-counter" role="img" aria-label={label} data-verdict={verdict}>
      <MatchJinnangCardFace cardId={root.cardId} size="trace">
        <MatchSeal player={source} />
        {last && last.seat !== root.seat && <MatchSeal player={players[last.seat]} />}
        {levy !== undefined && <LevyAmount amount={levy} />}
      </MatchJinnangCardFace>
      <div className="counter-targets">
        <TargetMarks players={players} board={board} targets={targets} compact />
      </div>
    </div>
  );
}
