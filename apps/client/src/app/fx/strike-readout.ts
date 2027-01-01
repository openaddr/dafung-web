import type { CityDamageOrigin } from "@dafung/core/engine/city-damage";
import type { CityStrike, StrikeFrame, StrikeLoss } from "./city-strike";
import { siegeWeapon } from "./timings";

type Damage = StrikeLoss & { readonly origin: CityDamageOrigin };

export function isStrikeDamage(loss: StrikeLoss | null): loss is Damage {
  return (
    loss !== null &&
    loss.beforeLevel !== undefined &&
    loss.origin !== "upgrade" &&
    loss.origin !== "restore"
  );
}

/** 只收每城已揭晓的末拍。前一击保留当时的回执和截止，不串成历史链。 */
export type StrikeReading = {
  readonly id: number;
  readonly strike: CityStrike;
} & (
  | { readonly stage: "voided"; readonly loss: null }
  | { readonly stage: Exclude<StrikeFrame["stage"], "voided">; readonly loss: Damage }
);

export type SiegeResult = StrikeReading & {
  /** 当前行已交还草选或新窗，不再单独亮出。同城续击时仍可对照上一次实扣。 */
  readonly yielded: boolean;
  readonly previous?: StrikeReading;
};

/** 识破原计没有城损，空城计保住最后一点有一笔实扣为零的回执。修缮等交还原读数。 */
export function strikeReading(
  id: number,
  { strike, loss, stage }: StrikeFrame,
): StrikeReading | undefined {
  if (stage === "voided") {
    if (siegeWeapon(strike.cardId) || strike.cardId === "火烧连营")
      return { id, strike, loss: null, stage };
    return;
  }
  return isStrikeDamage(loss) ? { id, strike, loss, stage } : undefined;
}

export function revealStrike(current: SiegeResult[], reading: StrikeReading): SiegeResult[] {
  const { tileIndex } = reading.strike;
  const prior = current.find((item) => item.strike.tileIndex === tileIndex);
  if (prior?.strike === reading.strike) return current;
  // 只接本城仍在原阅读时限内的上一击。换席、换牌、分批都不切断已公开的实扣。
  const previous = prior && strikeReading(prior.id, prior);
  return [...current.filter((item) => item !== prior), { ...reading, previous, yielded: false }];
}

/** 退下独立读数，保留同城下一击所需的对照和原到期时间。 */
export function yieldStrikes(current: SiegeResult[], occupied: (strike: CityStrike) => boolean) {
  const taken = current.filter((item) => !item.yielded && occupied(item.strike));
  if (!taken.length) return current;
  return current.map((item) => (taken.includes(item) ? { ...item, yielded: true } : item));
}

export function expireStrike(current: SiegeResult[], id: number) {
  const removed = current.find((item) => item.id === id || item.previous?.id === id);
  if (!removed) return current;
  if (removed.id === id) return current.filter((item) => item !== removed);
  return current.map((item) => (item === removed ? { ...item, previous: undefined } : item));
}
