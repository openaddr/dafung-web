// 组件收口:城池快查的正文为只读，返回走 Base UI Button，玩家详情的子层复用 ui/dialog。
import type { ReactNode, Ref } from "react";
import { TargetActionButton } from "./TargetActionButton";
import { cityBurnTurnsRemaining, shieldExpiryText } from "@app/components/board/city-scene";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { Sym } from "@app/screens/shared/Sym";
import type { CityDamageEntry } from "@dafung/core/engine/city-damage";
import { shieldPointsOf } from "@dafung/core/engine/city-shield";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { formatMoney } from "@dafung/core/engine/money";
import { Theme, playerColor, rgba } from "@dafung/core/engine/theme";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";
import { CityPortrait } from "./TileThumb";
import { CityName } from "./CityLevelsDialog";
import { tradePremiumText } from "./city-levels";
import { SCROLL_TESTIDS } from "./scroll/testids";

function CityDamageRanking({
  entries,
  seats,
}: {
  entries: readonly CityDamageEntry[];
  seats: readonly BoardSeat[];
}) {
  if (entries.length === 0) return null;
  const maxDamage = entries[0].damage;
  return (
    <section className="city-quick-damage">
      <h3>伤害排行榜</h3>
      <ol>
        {entries.map(({ seat, damage }) => (
          <li key={seat}>
            <div>
              <span className={seats[seat].isBankrupt ? "line-through" : undefined}>
                {seats[seat].guohao}
                {seats[seat].isBankrupt && <span className="sr-only">已破产</span>}
              </span>
              <span className="city-quick-damage-track" aria-hidden="true">
                <i
                  style={{
                    width: `${(damage / maxDamage) * 100}%`,
                    backgroundColor: rgba(playerColor(seats[seat].colorIndex)),
                  }}
                />
              </span>
              <strong>{damage} 点</strong>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

type CityQuickLookProps = {
  city: SeatCity;
  seats: readonly BoardSeat[];
  round: number;
};

export function CityQuickLook({
  city,
  seats,
  round,
  titleRef,
}: CityQuickLookProps & { titleRef?: Ref<HTMLHeadingElement> }) {
  const { tile, property, owner, capital } = city;
  const isCapital = owner !== null && capital?.seat === owner.seat;
  const burning = owner === null ? null : owner.burning;
  const shield = owner?.shield;
  // 开局未定都的席位临时停在格 0，不算同城。
  const present = seats.filter(
    (seat) => !seat.isBankrupt && seat.capitalIndex >= 0 && seat.position === tile.index,
  );
  const ownership = owner === null ? "无主" : `${owner.guohao}${isCapital ? "都城" : "持有"}`;
  return (
    <article className="city-quick" data-testid={SCROLL_TESTIDS.tileDetailScroll}>
      <header className="city-decision-portrait city-quick-header">
        <CityPortrait city={city} />
        <div>
          <h2 ref={titleRef} tabIndex={-1} data-testid={SCROLL_TESTIDS.scrollTitle}>
            <CityName key={tile.index} city={city} />
            {owner !== null && <span className="city-quick-level">{owner.level} 级</span>}
          </h2>
          <p>
            {Theme.cityTierNames[property.tier]} · {ownership}
          </p>
        </div>
      </header>
      <dl className={owner === null ? "city-quick-start" : "city-quick-facts"}>
        <div>
          <dt>城价</dt>
          <dd>{formatMoney(property.purchasePrice)}</dd>
        </div>
        <div>
          <dt>{owner === null ? "每轮收益" : isCapital ? "都城补给" : "每轮守城收益"}</dt>
          <dd>{formatMoney(owner === null ? city.income : owner.currentIncome)}</dd>
        </div>
        {owner === null ? (
          <div>
            <dt>初始防御</dt>
            <dd>{fullDefenseOf(INITIAL_CITY_LEVEL)}</dd>
          </div>
        ) : (
          <>
            <div>
              <dt>
                防御<span className="sr-only"> / 上限</span>
              </dt>
              <dd data-testid={SCROLL_TESTIDS.tileDetailDefense}>
                {owner.defense}/{owner.fullDefense}
              </dd>
            </div>
            <div>
              <dt>交易加成</dt>
              <dd>{tradePremiumText(owner.trade)}</dd>
            </div>
            {shield !== undefined && (
              <div className="city-quick-shield">
                <dt>护盾</dt>
                <dd>{shieldPointsOf(shield)}</dd>
                <dd className="city-quick-shield-expiry">
                  {shieldExpiryText(shield, owner.guohao, round)}
                </dd>
              </div>
            )}
          </>
        )}
      </dl>
      {burning !== null && (
        <p className="city-quick-burning">
          {seats[burning.sourceSeat].guohao}施加燃烧，剩余 {burning.marks} 枚火焰标记，
          {cityBurnTurnsRemaining(burning.progress)} 个实际回合后结算
        </p>
      )}
      {present.length > 0 && (
        <p className="city-quick-seats">同城 · {present.map(({ guohao }) => guohao).join("、")}</p>
      )}
      {owner !== null && <CityDamageRanking entries={owner.damageRanking} seats={seats} />}
    </article>
  );
}

export function CityQuickLookBack({
  onBack,
  children,
}: {
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="match-card-action-buttons">
      <TargetActionButton
        variant="primary"
        className="city-quick-back"
        data-testid={SCROLL_TESTIDS.scrollClose}
        onClick={onBack}
      >
        <Sym name="back" size={17} />
        {children}
      </TargetActionButton>
    </div>
  );
}

export function CityQuickLookDialog({
  city,
  seats,
  round,
  onClose,
}: CityQuickLookProps & { onClose: () => void }) {
  return (
    <DialogPeekInspection.Provider value={onClose}>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent className="city-quick-dialog" initialFocus={false}>
          <DialogTitle className="sr-only">{city.tile.name}</DialogTitle>
          <RoundClose />
          <ScrollArea className="city-quick-dialog-body">
            <CityQuickLook city={city} seats={seats} round={round} />
          </ScrollArea>
          <footer className="city-quick-dialog-footer">
            <CityQuickLookBack onBack={onClose}>返回玩家详情</CityQuickLookBack>
          </footer>
        </DialogContent>
      </Dialog>
    </DialogPeekInspection.Provider>
  );
}
