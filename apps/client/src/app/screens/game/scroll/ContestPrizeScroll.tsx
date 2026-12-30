// 组件收口：BannerShell 管暂收和系统返回，Base UI Toggle 只修改本席草选。
import { Toggle } from "@base-ui/react/toggle";
import type { PrizeIncome } from "@app/fx/contest-standings";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import type { ContestPrizes } from "@dafung/core/engine/contest-prize";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import { guidePriceOf } from "@dafung/core/engine/treasures";
import type {
  ContestPrizeInteractionView,
  SeatIntent,
} from "@dafung/core/protocol/seat-interaction";
import { TargetActionButton } from "../TargetActionButton";
import { BannerShell } from "./BannerShell";
import { SCROLL_TESTIDS as T } from "./testids";

/** 候选和已领明细都按件列价，同名珍宝也各占一行。 */
export function PrizeTreasures({
  treasures,
  income,
}: {
  treasures: readonly TreasureRecord[];
  income?: PrizeIncome["byTreasure"];
}) {
  const total = treasures.reduce((sum, item) => sum + guidePriceOf(item.level), 0);
  return (
    <span className="contest-prize-treasures">
      {treasures.map(({ id, name, level }) => {
        const receipt = income?.get(id);
        return (
          <span key={id}>
            {name}
            <span>
              <span className="sr-only">指导价</span>
              {formatMoney(guidePriceOf(level))}
            </span>
            {receipt && (
              <span className="text-attr-cash">
                <span className="sr-only">{receipt.skill} </span>
                {formatCashChange(receipt.amount)}
              </span>
            )}
          </span>
        );
      })}
      <span>
        指导价合计 <span>{formatMoney(total)}</span>
      </span>
    </span>
  );
}

function PrizeOption({ prize }: { prize: ContestPrizes[number] }) {
  const reason = prize.unavailableReason;
  switch (prize.kind) {
    case "cash":
      return (
        <>
          <span className="font-brush">银两</span> {formatMoney(prize.cash)}
          <span className="contest-prize-note">到账后参与本轮判胜</span>
        </>
      );
    case "jinnang":
      return (
        <>
          <span className="font-brush">锦囊</span> {prize.count} 张
          <span className="contest-prize-note">{reason === null ? "确认后随机摸取" : reason}</span>
        </>
      );
    case "treasure":
      return (
        <>
          <span className="font-brush">珍宝</span>{" "}
          {reason === null ? (
            <>
              {prize.treasures.length} 件
              <PrizeTreasures treasures={prize.treasures} />
            </>
          ) : (
            <span className="contest-prize-note">{reason}</span>
          )}
        </>
      );
  }
}

export function ContestPrizeScroll({
  name,
  cash,
  target,
  view: { candidates, selectedIndex, canConfirm },
  interactive,
  onIntent,
}: {
  name: string;
  cash: number;
  target: number;
  view: ContestPrizeInteractionView;
  interactive: boolean;
  onIntent: (intent: SeatIntent) => void;
}) {
  const touch = useButtonTouch(interactive);
  const confirmTouch = useButtonTouch(selectedIndex);
  const selected = selectedIndex === null ? null : candidates[selectedIndex];
  const allAvailable = candidates.every((prize) => prize.unavailableReason === null);
  return (
    <BannerShell
      title={name}
      className="contest-prize-scroll"
      headingAside={<span>{allAvailable ? "奖励三选一" : "奖励二选一"}</span>}
      onBack={interactive && selectedIndex !== null ? () => onIntent({ type: "back" }) : undefined}
      summary={
        <div role="status">
          {selected?.kind === "cash"
            ? `领取后 ${formatMoney(cash + selected.cash)}`
            : `现银 ${formatMoney(cash)}`}
          <span>目标 {formatMoney(target)}</span>
        </div>
      }
      footer={
        <div className="match-card-action-buttons">
          <TargetActionButton
            {...confirmTouch}
            variant="commit"
            disabled={!interactive || !canConfirm}
            data-testid={T.contestPrizeConfirm}
            onClick={() => onIntent({ type: "confirm" })}
          >
            确认领取
          </TargetActionButton>
        </div>
      }
    >
      <div className="contest-prize-options">
        {candidates.map((prize, index) => (
          <Toggle
            key={prize.kind}
            {...touch}
            type="button"
            disabled={!interactive || prize.unavailableReason !== null}
            data-prize={prize.kind}
            pressed={selectedIndex === index}
            data-testid={T.contestPrizeOption(index)}
            onPressedChange={() => onIntent({ type: "selectContestPrize", index })}
          >
            <PrizeOption prize={prize} />
          </Toggle>
        ))}
      </div>
    </BannerShell>
  );
}
