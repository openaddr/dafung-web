import { Button } from "@base-ui/react/button";
import type { CityAid, CityHit, CityTurnChange } from "@app/fx/city-damage-history";
import type { CityRecap } from "@app/fx/city-damage-recap";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { eventSeat, eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import { formatMoney } from "@dafung/core/engine/money";
import { activeSkillById } from "@dafung/core/engine/skills";
import type { BoardSeat } from "@dafung/core/protocol/seat-queries";
import { CityDamageRanking } from "./CityDamageRanking";
import { CityPayments, signedMoney } from "./CitySettlementPanel";

function reason({ damage, source }: CityHit) {
  switch (damage.origin) {
    case "burning":
      return "燃烧到期";
    case "fireBlast":
      if (source.kind !== "skill") throw new Error("火攻命中缺少公开技能");
      return activeSkillById(source.skillId).name;
    case "fireWall":
    case "jinnang":
      if (source.kind !== "jinnang") throw new Error("攻城命中缺少公开锦囊");
      return source.cardId;
    case "normal":
      return "城池受击";
  }
}

function aidSource({ source, aid }: CityAid, seats: readonly BoardSeat[]) {
  if (aid.expired) return "护盾到期";
  if (aid.rankingCleared) return "回都 · 伤害榜已清空";
  if (source.kind !== "jinnang") throw new Error("城池补益缺少公开锦囊");
  return `${seats[source.seat].guohao} · ${source.cardId}`;
}

function CityHitDetail({ hit, seats }: { hit: CityHit; seats: readonly BoardSeat[] }) {
  const { damage, holding, cash, conquest } = hit;
  const atImpact =
    conquest && conquest.laterDepartures.length > 0
      ? seats.map((seat, i) =>
          conquest.laterDepartures.includes(i) ? { ...seat, isBankrupt: false } : seat,
        )
      : seats;
  const { previousLevel, previousDefense, shieldLoss, defenseLoss, sourceSeat, impact } = damage;
  const owner = seats[eventSeat(seats, damage)].guohao;
  const attacker =
    sourceSeat === null ? "无来源" : eventSeatPlayer(seats, sourceSeat, "伤害来源").guohao;
  const shield = shieldPointsOf(damage.shield);
  return (
    <li>
      <p className="city-hit-origin">
        <span>
          {attacker} · {reason(hit)}
          {conquest && " · 最后一击"}
          {conquest && sourceSeat === damage.seat && "（误伤）"}
          {conquest && sourceSeat !== null && atImpact[sourceSeat].isBankrupt && "（已破产）"}
        </span>
        <span>
          {owner}守 {previousLevel} 级
        </span>
      </p>
      {shieldLoss > 0 && (
        <p>
          盾 {shield + shieldLoss}→{shield} · 扣盾 {shieldLoss} 点
        </p>
      )}
      <p>
        防 {previousDefense}→{damage.level < previousLevel ? 0 : damage.defense} · 扣防{" "}
        {defenseLoss} 点
      </p>
      {damage.trendBonus !== undefined && damage.trendBonus > 0 && (
        <p>实扣含东风 {damage.trendBonus} 点</p>
      )}
      {hit.protected && <p className="text-gold">空城计保城</p>}
      {damage.level < previousLevel && (
        <p>
          降至 {damage.level} 级 · 余防 {damage.defense}
        </p>
      )}
      {impact === "capitalBreached" && (
        <p>
          都城失守 · {owner}保旗{hit.zeroCapitalLoss && ` · 失去 ${formatMoney(0)}`}
        </p>
      )}
      {conquest && (
        <>
          <p className="text-gold">
            {holding === null
              ? "回到无主"
              : `${seats[holding.seat].guohao}接城 · 防 ${holding.defense}`}
            {" · "}
            {conquest.reason}
          </p>
          <CityDamageRanking
            title={
              cash.some(({ kind }) => kind === "pool")
                ? "攻陷时累计伤害 · 按占比分池"
                : "攻陷时累计伤害"
            }
            entries={damage.damageRanking}
            seats={atImpact}
          />
        </>
      )}
      <CityPayments cash={cash} seats={seats} />
      {hit.borrowedCard !== undefined && (
        <p>
          {owner} · 草船借箭收下「{hit.borrowedCard}」
        </p>
      )}
    </li>
  );
}

export function CityTurnDamage({
  changes,
  previous,
  recap,
  seats,
  waiting,
  failure,
}: {
  changes: readonly CityTurnChange[];
  previous: { turn: number; changes: readonly CityTurnChange[] };
  recap: CityRecap | undefined;
  seats: readonly BoardSeat[];
  waiting: boolean;
  failure: { message: string; retry: () => void } | null;
}) {
  if (!changes.length && !previous.changes.length && !recap && !waiting && !failure) return null;
  function list(title: string, entries: readonly CityTurnChange[]) {
    return (
      <div key={title}>
        <h3>{title}</h3>
        <ol aria-label={title}>
          {entries.map((entry) => {
            const key = `${entry.actionId}/${entry.id}`;
            if ("damage" in entry) return <CityHitDetail key={key} hit={entry} seats={seats} />;
            if ("purchase" in entry)
              return (
                <li key={key}>
                  <CityPayments cash={entry.purchase} seats={seats} />
                </li>
              );
            if ("income" in entry) {
              const { income } = entry;
              return (
                <li key={key} className="city-hit-origin">
                  <span>
                    {seats[income.seat].guohao} ·{" "}
                    {"level" in income ? `${income.level} 级守城收益` : "都城补给"}
                  </span>
                  <span className="text-money">{signedMoney(income.amount)}</span>
                </li>
              );
            }
            const { aid } = entry;
            return (
              <li key={key} className="city-hit-origin">
                <span>{aidSource(entry, seats)}</span>
                <span>
                  {seats[aid.owner].guohao} · {aid.item} {aid.before}→{aid.after}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    );
  }
  return (
    <section className="city-turn-detail">
      {changes.length > 0 &&
        list(changes.every((row) => "damage" in row) ? "本回合受击" : "本回合城况", changes)}
      {previous.changes.length > 0 && list(`第 ${previous.turn} 回合 · 收支`, previous.changes)}
      {recap?.turns.map(({ turn, hits }) => list(`第 ${turn} 回合 · 己城受击`, hits))}
      {failure !== null ? (
        <div role="alert">
          {failure.message}
          <Button className="note-btn" onClick={failure.retry}>
            重试
          </Button>
        </div>
      ) : (
        waiting && <p role="status">正在同步城况…</p>
      )}
    </section>
  );
}
