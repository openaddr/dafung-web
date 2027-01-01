import type { HoldingRecord } from "@dafung/core/engine/player-record";
import type { SeatPlayer } from "@dafung/core/protocol/seat-record";
import { pendingCities, strikeFrames, type StrikeFrame, type StrikePlayback } from "./city-strike";
import type { PlaybackState } from "./playback-progress";
import type { PublicActionGroup } from "./public-actions";
import { isStrikeDamage } from "./strike-readout";

/** 只取左翼刚归账的这一轮。跨批未收齐、主动核对部分收款与归座读历史都不重新落印。 */
export function settledCityIncome(
  groups: readonly PublicActionGroup[],
  income: StrikePlayback["income"],
) {
  if (!income?.complete) return;
  for (const group of groups) {
    if (group.round !== income.round) continue;
    for (const { receipts } of group.actions)
      for (const row of receipts)
        if (
          row.kind === "round" &&
          row.turn === income.turn &&
          row.number === income.round &&
          row.complete
        )
          return row;
  }
  return undefined;
}

/** 一击的完整结论与伤害榜一起揭晓。此前只展示已发生的退盾、见底和降级。 */
export function cityStage(frame: StrikeFrame | undefined, grouped: boolean) {
  if (!frame?.loss) return "waiting";
  const { loss, stage } = frame;
  if (stage === "shield") {
    // 同批先退盾，无盾城等实际扣防才消耗旧火。
    if (loss.shieldLoss === 0) return "waiting";
    return "shield";
  }
  if (stage === "lowered") return "lowered";
  if (
    stage === "vacated" ||
    (grouped && stage === "capitalBreach") ||
    (stage === "defense" &&
      (loss.impact === "demolished" ||
        loss.takeover !== null ||
        (grouped && loss.impact === "capitalBreached")))
  )
    return "breached";
  return "revealed";
}

/** 城匾和读屏逐城标出本击的实扣。只退盾的城先显示实扣，邻城的扣防仍等下一拍。 */
export function cityDamageReadouts(frame: StrikeFrame) {
  return strikeFrames(frame).flatMap((city) => {
    const { strike, loss } = city;
    if (
      !isStrikeDamage(loss) ||
      (loss.origin !== "fireBlast" &&
        !loss.protected &&
        loss.shieldLoss === 0 &&
        loss.defenseLoss === 0)
    )
      return [];
    const stage = cityStage(city, frame.group !== undefined);
    const waiting = stage === "waiting" || (stage === "shield" && loss.defenseLoss > 0);
    return [
      {
        tile: strike.tileIndex,
        strike,
        // 无来源的城损在棋盘上也有定位用的 strike，不能拿它当出手人。
        attacker: stage !== "waiting" && loss.sourceSeat !== null ? strike : undefined,
        origin: loss.origin,
        takeover: city.stage === "taken" || city.stage === "paid" ? loss.takeover : null,
        rewards: city.stage === "paid" ? loss.rewards : undefined,
        burning: loss.origin === "burning" && stage !== "waiting" ? loss : undefined,
        shieldLoss: stage === "waiting" ? undefined : loss.shieldLoss,
        defenseLoss: waiting ? undefined : loss.defenseLoss,
        sharpen: waiting ? undefined : loss.sharpen,
        trendBonus: waiting ? undefined : loss.trendBonus,
        protectedBy: loss.protected && !waiting ? loss.ownerGuohao : undefined,
        loweredLevel: loss.impact === "demolished" ? loss.level : undefined,
      },
    ];
  });
}

/** 副本已记下空城计的冷却。保城印揭晓前，同一城主的其他城仍按原有机会评估。 */
export function pendingProtection({ pending, frame }: StrikePlayback) {
  const seats = new Set<number>();
  const shown = frame ? cityDamageReadouts(frame) : [];
  for (const payment of pending) {
    for (const { strike, loss } of pendingCities(payment)) {
      if (
        loss.protected &&
        !shown.some((row) => row.strike === strike && row.protectedBy !== undefined)
      )
        seats.add(loss.owner);
    }
  }
  return seats;
}

/** 逐城取第一笔未揭晓的变化。下一击的前值已包括上一击，跨批和同批沿用同一顺序。
 *  交接前保留原主与原伤害榜，交接后使用下一笔前值，没有后续行动时直接读座位副本。 */
export function visibleCityPlayers(
  players: SeatPlayer[],
  { pending, frame }: StrikePlayback,
  pendingSeats: PlaybackState["pendingSeatChanges"],
) {
  const shown = frame === null ? [] : strikeFrames(frame);
  const purchases = pendingSeats.flatMap(({ seq, purchase }) =>
    purchase ? [{ seq, purchase }] : [],
  );
  const prior = new Map<string, { seat: number; holding: HoldingRecord }>();
  for (const payment of pending) {
    if (payment.kind !== "strikeResult") continue;
    for (const { strike, loss } of pendingCities(payment)) {
      const city = shown.find((entry) => entry.strike === strike);
      const stage = cityStage(city, frame?.group !== undefined);
      if (stage === "revealed") continue;
      const before = loss.beforeHolding;
      if (!before) throw new Error(`缺少揭晓前的持有记录：${strike.cityName}`);
      if (prior.has(before.propertyId)) continue;
      // 同城先失后买时，落印不能遮住更早的旧主。先买后受击时，未落印仍无主。
      const seal = purchases.find(({ purchase }) => purchase.propertyId === before.propertyId);
      if (seal && seal.seq < payment.progress!.seq) continue;
      const holding =
        stage === "waiting" || loss.beforeLevel === undefined
          ? before
          : {
              ...before,
              level: stage === "lowered" ? loss.level : loss.beforeLevel,
              defense:
                stage === "shield" ? loss.beforeDefense : loss.beforeDefense - loss.defenseLoss,
              shield: loss.shieldBatches === null ? undefined : loss.shieldBatches,
              burning: loss.burning,
            };
      prior.set(before.propertyId, { seat: loss.owner, holding });
    }
  }
  if (!purchases.length && !prior.size && !pendingSeats.some((row) => row.departure))
    return players;
  return players.map((player, seat) => {
    const exit = pendingSeats.find((row) => row.seat === seat && row.departure);
    if (exit?.departure) {
      const { capitalIndex, properties, heldSkills } = exit.departure;
      player = { ...player, isBankrupt: false, capitalIndex, properties, heldSkills };
    }
    const properties = player.properties.filter(
      (city) =>
        !prior.has(city.propertyId) &&
        // 破产后才有人买回这座城，旧主仍保留到倒旗，买家等落印。
        !purchases.some(
          ({ purchase, seq }) =>
            purchase.propertyId === city.propertyId && (!exit || seq < exit.seq),
        ),
    );
    for (const owner of prior.values()) if (owner.seat === seat) properties.push(owner.holding);
    return { ...player, properties };
  });
}
