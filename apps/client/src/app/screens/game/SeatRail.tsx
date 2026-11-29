// 组件收口：席位按钮复用 Base UI Button。目标段和沙盘传入同一意图。
// 顶栏按座次展示国号、银两和体力。
import { memo } from "react";
import { Button } from "@base-ui/react/button";
import { STAMINA_MAX } from "@dafung/core/engine/constants";
import { formatMoney } from "@dafung/core/engine/money";
import { skillMarksOf } from "@dafung/core/engine/roster";
import { isTriggerSkill, skillById } from "@dafung/core/engine/skills";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { useAutopilotOn, useNetStore } from "@app/store/netStore";
import { getController } from "@app/controllers/registry";
import { useDeltaFloat, DeltaFloats } from "./useDeltaFloat";
import { TESTIDS } from "./testids";
import "./layout.css";
import "./seat-target.css";

/** 体力色条转朱砂的濒耗竭线(原 SeatPopModal 单源迁本件,#1097 弹层退役;
 *  格上血条与诸侯详情体力条同规)。 */
export const STAMINA_LOW = 30;

/** 放逐标记阈值(#1378)读技表单源(core/skills fangzhu params;技表数据 bug
 *  当场炸出,不兜底)。 */
const FANGZHU_THRESHOLD = (() => {
  const def = skillById("fangzhu");
  if (!isTriggerSkill(def)) throw new Error("放逐标记:技表 fangzhu 非被动技(数据 bug)");
  return def.params!.threshold;
})();

/** 放逐标记进度(#1378):麾下槽位技能标记容器读 fangzhu 计数(读口单源
 *  roster.skillMarksOf,未启技=0 规范缺省);无标记=不挂(攒怒中才在场)。
 *  ready=标记已达阈值(待决窗问挂起中),呈现档位供样式呼吸。 */
function fangzhuMarkOf(p: WarlordDetails): { mark: number; ready: boolean } | null {
  let mark = 0;
  for (const slot of p.heroes) mark = Math.max(mark, skillMarksOf(slot, "fangzhu"));
  if (mark <= 0) return null;
  return { mark, ready: mark >= FANGZHU_THRESHOLD };
}

/** 目标状态与回合、身份可叠加。已定首选可同时是已选和当前步骤不可选。 */
interface SeatTargetState {
  available: boolean;
  selected: boolean;
  reason?: string;
}

interface SeatTargetSlot extends SeatTargetState {
  locked?: boolean;
  onPick: (seat: number) => void;
  onUnavailable: (seat: number, reason: string) => void;
}

/** 手牌计数封顶(#743 判词 A/#751 C 批):≥10 显示「9+」。 */
const HAND_COUNT_CAP = 9;
const handCountText = (count: number): string =>
  count > HAND_COUNT_CAP ? `${HAND_COUNT_CAP}+` : String(count);

interface SeatCellProps {
  p: WarlordDetails;
  seat: number;
  self: boolean;
  active: boolean;
  winner: boolean;
  hosted: boolean;
  located: boolean;
  reactionTarget: boolean;
  target?: SeatTargetSlot;
  onLocateSeat?: (seat: number) => void;
}

/** 只比较席位格展示的数据。位置和其他席位的资产变化可以独立更新。 */
function seatCellEqual(a: SeatCellProps, b: SeatCellProps): boolean {
  return (
    a.p.guohao === b.p.guohao &&
    a.p.colorIndex === b.p.colorIndex &&
    a.p.isBankrupt === b.p.isBankrupt &&
    a.p.cash === b.p.cash &&
    a.p.stamina === b.p.stamina &&
    a.p.properties.length === b.p.properties.length &&
    a.p.jinnangHandCount === b.p.jinnangHandCount &&
    a.p.heroes === b.p.heroes &&
    a.seat === b.seat &&
    a.self === b.self &&
    a.active === b.active &&
    a.winner === b.winner &&
    a.hosted === b.hosted &&
    a.located === b.located &&
    a.reactionTarget === b.reactionTarget &&
    a.onLocateSeat === b.onLocateSeat &&
    a.target?.available === b.target?.available &&
    a.target?.selected === b.target?.selected &&
    a.target?.reason === b.target?.reason &&
    a.target?.locked === b.target?.locked &&
    a.target?.onPick === b.target?.onPick &&
    a.target?.onUnavailable === b.target?.onUnavailable
  );
}

/** 单张席位格。目标段点选目标，其余时间在沙盘定位。 */
const SeatCell = memo(function SeatCell({
  p,
  seat,
  self,
  active,
  winner,
  hosted,
  located,
  reactionTarget,
  target,
  onLocateSeat,
}: SeatCellProps) {
  const seatLabel = active ? `${p.guohao} · 当前回合` : p.guohao;
  const reactionDescription = reactionTarget ? "本次锦囊的公开目标，待结算" : undefined;
  if (target?.available === false && target.reason == null)
    throw new Error(`席位 ${seatLabel} 不可选，但缺少原因`);
  // 放逐标记进度(#1378):攒怒中(标记>0)挂席位格底缘金色进度轨,满档呼吸;
  // 状态表达 §4.6(进度即状态,不落文字标牌;数值与名词在 aria-label)。
  const skillMark = fangzhuMarkOf(p);
  // 变化浮标(#495,全员含自机):首帧只立基准不浮,跨快照跳变才出标。浮标挂行内
  // relative 容器(带 testid 的数值本体保持纯文本,e2e textContent 断言不受浮标串扰)。
  const cashFloats = useDeltaFloat(p.cash);
  const staminaFloats = useDeltaFloat(p.stamina);
  const seal = playerSealPaint(p.colorIndex);
  return (
    <li
      data-testid={self ? TESTIDS.seatSelf : TESTIDS.seat(seat)}
      data-seat-reaction-target={reactionTarget || undefined}
      className={
        "seat" +
        (self ? " self" : "") +
        (active ? " active" : "") +
        (winner ? " won" : "") +
        (p.isBankrupt ? " bankrupt" : "") +
        (located ? " located" : "") +
        (target?.available ? " candidate" : "") +
        (target?.selected ? " picked" : "") +
        (target && !target.available && !target.selected ? " unavailable" : "")
      }
      style={{
        ["--pc" as string]: rgba(seal.fill),
        ["--pc-seal" as string]: rgba(seal.ink),
      }}
    >
      {/* 首行保留国号、托管状态与银两。 */}
      <div className="l1">
        <span className="pseal">
          {p.guohao.charAt(0)}
          <svg className="seat-seal-mark" viewBox="0 0 12 4" aria-hidden="true" focusable="false">
            <path d={seal.mark} fill={rgba(seal.markInk)} />
          </svg>
          {hosted && (
            <span
              className="hosted"
              data-testid={TESTIDS.seatHosted(seat)}
              role="img"
              aria-label="托管中"
            >
              <svg viewBox="0 0 16 16" width={8} height={8} aria-hidden="true" focusable="false">
                <g stroke="currentColor" strokeWidth={1.8} fill="none" strokeLinecap="round">
                  <circle cx="8" cy="8" r="2.6" />
                  <path d="M8 1.6 V3.6 M8 12.4 V14.4 M1.6 8 H3.6 M12.4 8 H14.4 M3.5 3.5 L4.9 4.9 M11.1 11.1 L12.5 12.5 M12.5 3.5 L11.1 4.9 M4.9 11.1 L3.5 12.5" />
                </g>
              </svg>
            </span>
          )}
        </span>
        {/* 现金主数:无千分位省「两」(格上口径)。testid 挂内层纯数 span,浮标在
            外层 relative 容器——textContent 不受串扰 */}
        <span className="cash relative">
          <span data-testid={TESTIDS.seatCash(seat)}>{p.cash}</span>
          <DeltaFloats
            floats={cashFloats}
            fmt={(d) => (d > 0 ? "+" : "−") + formatMoney(Math.abs(d))}
          />
        </span>
      </div>
      <div className="l2">
        <span
          className="seat-stamina relative"
          role="meter"
          aria-label="体力"
          aria-valuemin={0}
          aria-valuemax={STAMINA_MAX}
          aria-valuenow={p.stamina}
        >
          <span className={"strack" + (p.stamina < STAMINA_LOW ? " low" : "")} aria-hidden="true">
            <i style={{ width: `${(p.stamina / STAMINA_MAX) * 100}%` }} />
          </span>
          <span data-testid={TESTIDS.seatStamina(seat)}>{p.stamina}</span>
          <DeltaFloats
            floats={staminaFloats}
            fmt={(d) => (d > 0 ? "+" : "−") + String(Math.abs(d))}
          />
        </span>
        <span
          className="ai"
          data-testid={TESTIDS.seatAttr(seat, "city")}
          aria-label={`城池 ${p.properties.length}`}
        >
          <i className="ai-tag">城</i>
          {p.properties.length}
        </span>
        <span
          className="ai"
          data-testid={TESTIDS.seatAttr(seat, "hand")}
          aria-label={`锦囊手牌 ${p.jinnangHandCount}`}
        >
          <i className="ai-tag">牌</i>
          {handCountText(p.jinnangHandCount)}
        </span>
      </div>
      {/* 放逐标记进度(#1378):格底缘 2px 金色进度轨(攒怒中在场,满档呼吸),
          状态表达 §4.6——进度即状态,格上零文字标牌;数值与名词进 aria-label。
          阈值读技表单源(SeatRail 模块头 FANGZHU_THRESHOLD);超出阈值的部分随
          发动归零舍弃,进度封顶 100%。 */}
      {skillMark != null && (
        <span
          className={"skmark" + (skillMark.ready ? " ready" : "")}
          data-testid={TESTIDS.seatSkillMark(seat)}
          role="img"
          aria-label={`放逐 ${skillMark.mark}/${FANGZHU_THRESHOLD}`}
        >
          <i
            style={{
              width: `${Math.min(100, Math.round((skillMark.mark / FANGZHU_THRESHOLD) * 100))}%`,
            }}
          />
        </span>
      )}
      {onLocateSeat && (
        <Button
          type="button"
          data-testid={TESTIDS.seatLocate(seat)}
          className="seat-target"
          aria-current={active || undefined}
          aria-pressed={located}
          aria-label={`沙盘定位 · ${seatLabel}，现金 ${p.cash} 两，体力 ${p.stamina}/${STAMINA_MAX}，城池 ${p.properties.length} 座，锦囊 ${p.jinnangHandCount} 张`}
          aria-description={reactionDescription}
          onClick={() => onLocateSeat(seat)}
        />
      )}
      {target && (
        <Button
          type="button"
          data-testid={TESTIDS.seatTarget(seat)}
          className="seat-target"
          disabled={target.locked}
          aria-pressed={target.available || target.selected ? target.selected : undefined}
          aria-label={
            target.available ? `指定 ${seatLabel} 为目标` : `查看 ${seatLabel} · ${target.reason}`
          }
          aria-description={reactionDescription}
          onClick={() => {
            if (target.available) target.onPick(seat);
            else target.onUnavailable(seat, target.reason!);
          }}
        />
      )}
    </li>
  );
}, seatCellEqual);

/** 全员按座序显示。selfSeat 是屏前身份，热座也独立于当前回合和决策视角。 */
interface SeatRailProps {
  warlords: readonly WarlordDetails[];
  selfSeat: number;
  activeSeat: number | null;
  winner: string | null;
  locatedSeat?: number;
  announcedSeats?: readonly number[];
  onLocateSeat: (seat: number) => void;
  targets?: {
    bySeat: Map<number, SeatTargetState>;
    locked?: boolean;
    onPick: (seat: number) => void;
    onUnavailable: (seat: number, reason: string) => void;
  };
}

export function SeatRail({
  warlords,
  selfSeat,
  activeSeat,
  winner,
  locatedSeat,
  announcedSeats,
  onLocateSeat,
  targets,
}: SeatRailProps) {
  // 托管常驻微标(#770)每席位取值,与 useAutopilotOn 同一双源分式:
  // 联机 = 座位广播全席位回读(seat-projection autoPilot,ADR-0028 单一开关——
  // 大厅座位列表同源),本座走 selfHosted 同值;单机 = 控制器本地标记(热座唯一
  // 真人座=自机,bot 非托管恒 false)。seats 直取不设兜底:联机在座席查无 = 接线 bug。
  const controller = getController();
  const selfHosted = useAutopilotOn(controller);
  const netSeats = useNetStore((s) => (s.roomId !== "" ? s.seats : null));
  const hosted = (seat: number): boolean =>
    seat === selfSeat ? selfHosted : netSeats != null ? netSeats[seat].autoPilot : false;

  const targetSlot = (seat: number): SeatTargetSlot | undefined => {
    if (targets == null) return undefined;
    const t = targets.bySeat.get(seat);
    if (t == null) throw new Error(`选席时缺少席位 ${seat} 的状态`);
    return {
      ...t,
      locked: targets.locked,
      onPick: targets.onPick,
      onUnavailable: targets.onUnavailable,
    };
  };

  return (
    <ol
      data-testid={TESTIDS.seatRail}
      aria-label="诸侯席位"
      className="seat-rail"
      style={{ ["--seat-count" as string]: warlords.length }}
    >
      {warlords.map((p, seat) => (
        <SeatCell
          key={p.id}
          p={p}
          seat={seat}
          self={seat === selfSeat}
          active={seat === activeSeat}
          winner={winner === p.id}
          hosted={hosted(seat)}
          located={targets == null && locatedSeat === seat}
          reactionTarget={announcedSeats?.includes(seat) === true}
          target={targetSlot(seat)}
          onLocateSeat={targets == null ? onLocateSeat : undefined}
        />
      ))}
    </ol>
  );
}
