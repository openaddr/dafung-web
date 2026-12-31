import type { CityDamageOrigin } from "@dafung/core/engine/city-damage";
import type { CityStrike, StrikeFrame, StrikeLoss } from "./city-strike";
import { siegeWeapon } from "./timings";

type Damage = StrikeLoss & { readonly origin: CityDamageOrigin };

function isDamage(loss: StrikeLoss | null): loss is Damage {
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
  return isDamage(loss) ? { id, strike, loss, stage } : undefined;
}

export function revealStrike(current: SiegeResult[], reading: StrikeReading): SiegeResult[] {
  const { turn, tileIndex } = reading.strike;
  const prior = current.find((item) => item.strike.tileIndex === tileIndex);
  if (prior?.strike === reading.strike) return current;
  const previous = prior?.strike.turn === turn ? strikeReading(prior.id, prior) : undefined;
  return [...current.filter((item) => item !== prior), { ...reading, previous, yielded: false }];
}

export function expireStrike(current: SiegeResult[], id: number) {
  const removed = current.find((item) => item.id === id || item.previous?.id === id);
  if (!removed) return current;
  if (removed.id === id) return current.filter((item) => item !== removed);
  return current.map((item) => (item === removed ? { ...item, previous: undefined } : item));
}
