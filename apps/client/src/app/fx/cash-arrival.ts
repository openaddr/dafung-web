import type { CashArrivalCue, JinnangSettlement, MarchRoll } from "./presentation";
import type { DeferredSound } from "./audio";
import type { CityIncome, StrikeGroup, StrikeLoss } from "./city-strike";
import { useFxStore } from "./fxStore";

function yieldsToJinnang({ gameId, rootSeq, city }: JinnangSettlement): boolean {
  // 只看抵达时同一原窗已经亮出的牌。连续识破待答时仍可独立归账，收线或终判时让位。
  const { publicCards, strike } = useFxStore.getState();
  if (rootSeq !== null && publicCards?.gameId === gameId) {
    const { table } = publicCards;
    if (table.kind === "jinnang" && table.rootSeq === rootSeq) {
      if (table.stage === "waiting") return false;
      if (table.stage !== "played") return true;
    }
  }
  if (!city) return false;
  // 多城在扣防后直接归账或落重音。单城普通命中奖励随即起飞，易主在交接拍落音。
  // 单城先破防、再重建或保留都城时，技能归账与稍后的发奖分得开。
  if (city.group)
    return (
      city.group.rewards.length > 0 ||
      city.group.cities.some(
        ({ loss }) => loss.sound === "cityBreach" || loss.sound === "cityConquest",
      )
    );
  // 等答期间铜钱已在途，放行后抵达也可能刚好还在这笔破防的扣防拍。
  const { frame } = strike;
  return (
    city.loss.sound === "cityConquest" ||
    (city.loss.impact === "hit" && city.loss.rewards.length > 0) ||
    (city.loss.sound === "cityBreach" && frame?.loss === city.loss && frame.stage === "defense")
  );
}

/** 同步起飞的一拨。每枚独立到账，发声取决于整拨的收入来源和收款席。 */
export class CashWave {
  private receipts: { playerId: string; cue: CashArrivalCue }[] = [];
  /** 减少动态效果时先就地结清各枚，到本拨收齐时一并决定是否发声。 */
  staticCoin?: DeferredSound;

  /** 不同枚可能共用同一笔结算。撤回时只剔除本枚，正常抵达仍参与整拨判断。 */
  add(playerId: string, cues: readonly CashArrivalCue[]): () => void {
    const flight = cues.map((cue) => ({ playerId, cue }));
    this.receipts.push(...flight);
    return () => {
      this.receipts = this.receipts.filter((receipt) => !flight.includes(receipt));
    };
  }

  includesSupply(turn: number): boolean {
    return this.receipts.some(({ cue }) => cue.supply?.turn === turn);
  }

  claim(promptedOwners: WeakMap<MarchRoll, Set<string>>): boolean {
    // 只有车水马龙的收入时，到账才登记。整拨有一位新城主就响，混合收入不占首声。
    if (this.receipts.every(({ cue }) => cue.skill?.source?.kind === "city")) {
      let hasNewOwner = false;
      for (const { playerId, cue } of this.receipts) {
        const source = cue.skill!.source!;
        if (source.kind !== "city") throw new Error("途经收入缺少城池");
        const { march } = source;
        const owners = promptedOwners.get(march);
        if (owners?.has(playerId)) continue;
        hasNewOwner = true;
        if (owners) owners.add(playerId);
        else promptedOwners.set(march, new Set([playerId]));
      }
      return hasNewOwner;
    }
    const transfer = this.receipts.some(({ cue }) => cue.event === "cashTransfer");
    const income = this.receipts.filter(({ cue }) => cue.event === "coin");
    if (income.every(({ cue }) => cue.jinnang && yieldsToJinnang(cue.jinnang))) return false;
    // 细水长流不单独发声。其他被动收入有交接时让出，补给与城池奖励仍独立归账。
    return income.some(
      ({ cue }) => cue.skill === undefined || (!transfer && cue.skill.skillId !== "suifeng"),
    );
  }
}

type Payment = CashWave | CityIncome | StrikeGroup | StrikeLoss;

/** 每个表现队列一份。单城奖励或补给抵达的回调可能唤醒正在等它的下一笔，
 *  甚至下一批。首声立即播放，在同一任务内让这些同步交接与微任务共用本拍。 */
export class CashArrivalSound {
  private readonly settled = new WeakSet<Payment>();
  private readonly promptedOwners = new WeakMap<MarchRoll, Set<string>>();
  private beat: { timer: ReturnType<typeof setTimeout>; payment: Payment } | undefined;
  private round: number | undefined;

  constructor(private readonly onCoin: () => void) {}

  get playedThisBeat(): boolean {
    return this.beat !== undefined;
  }

  supplyPlayedThisBeat(turn: number): boolean {
    const payment = this.beat?.payment;
    return payment instanceof CashWave && payment.includesSupply(turn);
  }

  settle(payment: Payment, play: DeferredSound): void {
    if (this.settled.has(payment)) return;
    this.settled.add(payment);
    if ("round" in payment) {
      // 新一轮的末笔是独立结算，即使两轮连续追平。
      if (this.round !== undefined && this.round !== payment.round) this.endBeat();
      this.round = payment.round;
    }
    if (this.beat !== undefined) return;
    if (payment instanceof CashWave && !payment.claim(this.promptedOwners)) return;
    if (!play()) return;
    this.onCoin();
    this.beat = { timer: setTimeout(() => this.endBeat(), 0), payment };
  }

  endBeat(): void {
    clearTimeout(this.beat?.timer);
    this.beat = undefined;
    this.round = undefined;
  }
}
