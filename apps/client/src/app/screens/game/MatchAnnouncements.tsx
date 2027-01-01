import { ownFire, strikeFrames, type StrikeFrame } from "@app/fx/city-strike";
import { cityStage } from "@app/fx/city-visibility";
import { spearDescription } from "@app/fx/sharpen-spear";
import { siegeWeapon } from "@app/fx/timings";
import { useFxStore } from "@app/fx/fxStore";
import type { MarchReadout } from "@app/fx/presentation";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { bankruptcySummary } from "@app/fx/settlement-reading";
import type { GameSnapshot, SeatView } from "@app/store/gameStore";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { activeSkillById } from "@dafung/core/engine/skills";
import { marchArrivalVerb, marchBonusText, marchReceiptText } from "./MarchPanel";
import { reactionAnnouncement } from "./reaction-play";
import type { SeatRoles, useSeatDecisions } from "./seat-roles";
import { useTurnOpening } from "./TurnOpening";

/** 只说这一拍的城况。亮牌报告牌序和判词，席位报告实际到账。 */
function cityChange(frame: StrikeFrame, grouped: boolean) {
  const { strike, loss } = frame;
  const city = strike.cityName;
  // 判词由牌叠报告。作废的攻城牌只有目标城免损，不能当成一次实扣为零的命中。
  if (frame.stage === "voided" && (siegeWeapon(strike.cardId) || strike.cardId === "火烧连营"))
    return `${city}免损`;
  const stage = cityStage(frame, grouped);
  if (!loss || stage === "waiting") return null;
  const source = loss.sourceSeat === null ? "" : strike.guohao;
  const changes = [];
  switch (loss.origin) {
    case "purify":
      return `${loss.ownerGuohao}的${city}清除燃烧 ${loss.beforeBurning.marks} 枚`;
    case "fortify":
    case "expired":
      return `${loss.ownerGuohao}的${city}${loss.origin === "expired" ? "护盾到期" : "布防"}，护盾 ${loss.beforeShield} 到 ${loss.shield}`;
    case "restore":
      return `${loss.ownerGuohao}的${city}恢复防御 ${loss.restored} 点，现有 ${loss.defense} 点`;
    case "upgrade":
      return `${loss.ownerGuohao}的${city}升至 ${loss.level} 级，防御 ${loss.defense} 点`;
    case "burning":
      changes.push(source ? `${source}施加的燃烧到期` : "燃烧到期");
      break;
    case "fireBlast":
      changes.push(source + activeSkillById(strike.cardId!).name);
      break;
    case "fireWall":
      changes.push(source + strike.fireSource!.cardId);
      break;
    case "jinnang":
      changes.push(source + strike.cardId!);
      break;
    case "normal":
      if (source) changes.push(source);
      break;
  }
  changes.push(city);
  if (ownFire(frame)) changes.push("己方城池");
  if (loss.shieldLoss) changes.push(`扣盾 ${loss.shieldLoss} 点，余盾 ${loss.shield} 点`);
  if (stage !== "shield" || !loss.defenseLoss) {
    changes.push(`扣防 ${loss.defenseLoss} 点`);
    if (loss.trendBonus !== undefined) changes.push(`含东风已至加伤 ${loss.trendBonus} 点`);
    if (stage === "revealed" && loss.impact === "demolished")
      changes.push(`降至 ${loss.level} 级，余防 ${loss.defense} 点`);
    else {
      const defense =
        stage === "breached" || stage === "lowered"
          ? 0
          : loss.takeover
            ? loss.takeover.defense
            : loss.defense;
      if (defense !== null) changes.push(`防御 ${defense} 点`);
    }
    if (loss.sharpen) changes.push(spearDescription(loss.sharpen));
    if (loss.protected) changes.push(`${loss.ownerGuohao}空城计保城`);
    if (loss.origin === "fireBlast" && loss.burning) changes.push("燃烧");
  }
  if (stage === "lowered") changes.push(`降至 ${loss.level} 级`);
  if (stage === "revealed") {
    if (loss.takeover)
      changes.push(
        loss.takeover.toSeat === null
          ? "回到无主"
          : `${loss.takeover.ownerGuohao}${loss.takeover.reason}，接城`,
      );
    if (loss.impact === "capitalBreached" && (frame.stage === "retained" || frame.stage === "paid"))
      changes.push(`${loss.ownerGuohao}保旗`);
  }
  return changes.join("，");
}

type Visit = ReturnType<typeof useSeatDecisions>["trade"];

/** 途中不预报城名或报价。逐格读数留给主动查阅，只在启程、暂驻和落点通知。 */
function marchChange(march: MarchReadout | null, visit: Visit) {
  if (visit !== null && (!march || march.stage === "arrived")) {
    const { city, visitor, settlingTrade } = visit;
    return settlingTrade
      ? `${city.tile.name}珍宝托管，等待${visitor.guohao}清偿`
      : `${visitor.guohao}到达${city.tile.name}，等待城主${city.owner!.guohao}决定是否交易`;
  }
  if (!march) return null;
  const { guohao, walked, totalSteps, bonuses } = march;
  if (march.stage === "moving") {
    if (march.approach.length > 0) return `${guohao}获放行，继续行军`;
    const gain = bonuses ? `，${marchBonusText(bonuses)}` : "";
    return `${guohao}掷出 ${march.die} 点${gain}，行军 ${totalSteps} 格`;
  }
  if (march.stage === "inspection") return `${guohao}暂驻${march.cityName}，等待拦检`;
  return [
    `${guohao}${marchArrivalVerb(march)}${march.cityName}，已行 ${walked} 格`,
    // 拦停的牌面和打出者由亮牌区读出。
    marchReceiptText({ walked, totalSteps, capitalHalt: march.capitalHalt }),
  ]
    .filter(Boolean)
    .join("，");
}

/** 城主可能在落点退场后才答复。沿用棋盘上的本次行军和已经揭晓的回执。 */
function LandingResult({ settlements }: { settlements: readonly PublicActionGroup[] }) {
  const arrival = useFxStore((s) => s.marchArrival);
  if (arrival?.stage !== "arrived") return null;
  const group = settlements.find(({ turn, kind }) => kind === "turn" && turn === arrival.turn);
  if (!group) return null;
  for (const { purchase, refusedBy } of group.actions) {
    if (refusedBy !== undefined) return `${arrival.cityName}城主${refusedBy}不交易`;
    if (purchase) return `${arrival.guohao}购得${arrival.cityName}`;
  }
  return null;
}

/** 倒旗、减动和追平都在交回城池时留下同一枚原主印。归座不补印，也不补读旧账。 */
function BankruptcyResult({
  settlements,
  board,
}: {
  settlements: readonly PublicActionGroup[];
  board: SeatBoard;
}) {
  const exits = useFxStore((s) => s.releasedCities);
  if (!exits.length) return null;
  const actions = settlements.flatMap((group) => group.actions);
  return exits.map(({ id, event }) => {
    const action = actions.find(
      ({ bankruptcy }) => bankruptcy && board.seats[bankruptcy.seat].id === event.playerId,
    );
    if (!action?.bankruptcy) return null;
    const { bankruptcy, tradeUpgrade } = action;
    const { title, secondary } = bankruptcySummary(bankruptcy, board.seats, tradeUpgrade);
    const result = [event.guohao + title, bankruptcy.returned && "退回牌堆", secondary];
    return <span key={id}>{result.filter(Boolean).join("，")}</span>;
  });
}

/** 本席应答、拦检暂驻和探宝各有实时读数。旁观只读公开的原计与本环关系。 */
function waitingForResponse(reaction: GameSnapshot["pendingReaction"], board: SeatBoard) {
  if (!reaction) return null;
  const { view } = reaction;
  if (view.kind === "march" || (view.kind === "pindian" && view.preview.kind === "treasure"))
    return null;
  const { text, range } = reactionAnnouncement(view, board, undefined);
  return <span key={reaction.seq}>{`${text}，${range}，等待响应`}</span>;
}

/** 随对局常驻。切页、查账和滚动不会重挂实时区，也不从历史行动补读。 */
export function MatchAnnouncements({
  active,
  inspecting,
  visit,
  board,
  settlements,
  seatView,
  roles,
  interrupted,
  next,
}: {
  active: boolean;
  inspecting: boolean;
  visit: Visit;
  board: SeatBoard;
  settlements: readonly PublicActionGroup[];
  seatView: SeatView;
  roles: SeatRoles;
  interrupted: boolean;
  next: string | null;
}) {
  const frame = useFxStore((s) => s.strike.frame);
  const march = useFxStore((s) => s.marchReadout);
  const moving = useFxStore((s) => visit !== null && s.marching.has(visit.visitor.id));
  const observerWindow = seatView.reaction?.asked ? null : seatView.snapshot.pendingReaction;
  const opening = useTurnOpening(seatView, roles, interrupted);
  return (
    <>
      {opening.stamp}
      {/* 快查不移焦，只有本席交棒仍可读。收印和退出快查都不更新这句话。 */}
      <div className="sr-only" role="status" aria-live={active ? "polite" : "off"}>
        {opening.announcement}
      </div>
      <div
        className="sr-only"
        role="status"
        aria-live={active && !inspecting ? "polite" : "off"}
        aria-atomic="false"
      >
        <span>{opening.announcement === null && roles.turnLabel}</span>
        <span>{next}</span>
        <span>{!march && roles.marchOrder && `行军准备，${roles.marchOrder.text}`}</span>
        {waitingForResponse(observerWindow, board)}
        <span>{marchChange(march, moving ? null : visit)}</span>
        <span>
          <LandingResult settlements={settlements} />
        </span>
        <BankruptcyResult settlements={settlements} board={board} />
        {frame &&
          strikeFrames(frame).map((city) => (
            <span key={city.strike.tileIndex}>{cityChange(city, frame.group !== undefined)}</span>
          ))}
      </div>
    </>
  );
}
