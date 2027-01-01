import { formatMoney } from "@dafung/core/engine/money";
import { capitalRecipients, type StrikeReward } from "./city-strike";
import { CITY_REWARD_NAMES, type CityRewardKind } from "./settlement-receipt";
import { CitySeal } from "./CityCloseup";

export { CITY_REWARD_NAMES };

/** 一剑扣防、裂城攻陷、分银与开疆旗。小尺寸也靠轮廓区分，不依赖颜色。 */
const SYMBOLS = {
  damage: (
    <path fill="var(--color-money)" d="M1 17l4-4-3-3 2-2 8 8-2 2-3-3-4 4zM6 8l7-6 6-1-1 6-6 7z" />
  ),
  conquest: (
    <path
      fill="var(--color-gold-bright)"
      d="M1 3h4v4h2V2h4L6 11h4l-5 7H1zM19 3h-4v4h-2l-2 2h4l-6 9h10z"
    />
  ),
  pool: (
    <path
      fill="var(--color-paper)"
      d="M9 1a9 9 0 0 0-5.7 15L9 9.5zM11 1v8h8a9 9 0 0 0-8-8M19 11h-8.5L5 17.5A9 9 0 0 0 19 11"
    />
  ),
  expansion: <path fill="var(--color-card-gold)" d="M3 1h3v2h13l-5 5 5 5H6v6H3z" />,
} satisfies Record<CityRewardKind, React.ReactNode>;
const ORDER = Object.keys(SYMBOLS) as CityRewardKind[];

export function CityRewardIcon({ kind }: { kind: CityRewardKind }) {
  return (
    <svg
      aria-hidden
      width="1em"
      height="1em"
      viewBox="0 0 20 20"
      className="inline-block align-text-bottom"
    >
      {SYMBOLS[kind]}
    </svg>
  );
}

/** 城上按收款国号列本城奖励，与接城印分开。席位只保留种类，金额按席合计。 */
export function CityRewardMarks({
  rewards,
  onSeat = false,
  capital = false,
}: {
  rewards: readonly StrikeReward[];
  onSeat?: boolean;
  capital?: boolean;
}) {
  if (rewards.length === 0) return null;
  if (capital)
    return (
      <span className="city-reward-marks city-capital-rewards" aria-hidden>
        {(["pool", "damage"] as const).map((kind) => {
          const recipients = capitalRecipients(rewards, kind);
          return (
            recipients.length > 0 && (
              <span key={kind}>
                <CityRewardIcon kind={kind} />
                {recipients.map(({ seat, guohao, colorIndex, amount }) => (
                  <span key={seat}>
                    <CitySeal guohao={guohao} color={colorIndex} />+{formatMoney(amount)}
                  </span>
                ))}
              </span>
            )
          );
        })}
      </span>
    );
  if (!onSeat)
    return (
      <span className="city-reward-marks city-strike-rewards" aria-hidden>
        {rewards.map(({ seat, guohao, colorIndex, parts }) => (
          <span key={seat}>
            <CitySeal guohao={guohao} color={colorIndex} />
            {parts.map(({ kind, amount }) => (
              <span key={kind}>
                <CityRewardIcon kind={kind} />+{formatMoney(amount)}
              </span>
            ))}
          </span>
        ))}
      </span>
    );
  const kinds = new Set(rewards.flatMap(({ parts }) => parts.map(({ kind }) => kind)));
  return (
    <span className="city-reward-marks" aria-hidden>
      {ORDER.map((kind) => kinds.has(kind) && <CityRewardIcon kind={kind} key={kind} />)}
    </span>
  );
}

/** 单项只读一次金额。多城按原城序播读，最后接席位的本次合计。 */
export function SeatReward({ reward, deducted }: { reward: StrikeReward; deducted?: number }) {
  const { guohao, parts } = reward;
  const total = parts.length > 1 || deducted !== undefined;
  const items = parts.map(({ tileIndex, cityName, kind, amount, defenseLoss }, index) => {
    const city = index === 0 || parts[index - 1].tileIndex !== tileIndex ? cityName : "";
    const reason =
      kind === "damage" ? `扣防 ${defenseLoss} 点，` : kind === "conquest" ? "最后一击" : "";
    return city + reason + CITY_REWARD_NAMES[kind] + (total ? ` ${formatMoney(amount)}` : "");
  });
  if (deducted !== undefined) items.push(`都城失守扣款 ${formatMoney(deducted)}`);
  return (
    <>
      <span className="sr-only">
        {guohao}，{items.join("，")}
        {total && "，合计"}
      </span>
      <CityRewardMarks rewards={[reward]} onSeat />
    </>
  );
}
