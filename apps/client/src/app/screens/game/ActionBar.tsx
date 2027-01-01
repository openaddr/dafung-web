// 组件收口：拍板按钮使用 TargetActionButton。
import { useId, useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { useJinnangTrend } from "@app/components/card/JinnangCardFace";
import { SpearTip } from "@app/fx/SpearTip";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { Sym } from "@app/screens/shared/Sym";
import type { ChoiceOption } from "@dafung/core/engine/choices";
import { CITY_JINNANG_RANGE, jinnangCardOf } from "@dafung/core/engine/jinnang";
import { jinnangText, ramRange } from "@dafung/core/engine/trend-range";
import type { JinnangScope } from "./jinnang-targets";
import type { CityRangeHint } from "./use-city-range";
import { heldCardAction } from "./jinnang-play";
import { MatchSeal } from "./MatchHeading";
import { AttackEstimate, AttackSummary, singleAttackResult } from "./AttackEstimate";
import type { RackPreviewStore } from "./use-hand-rack-gesture";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";

interface PrimaryAction {
  label: string;
  variant: "commit" | "primary";
}

interface ActionBarProps {
  preview: RackPreviewStore;
  targeting: boolean;
  primaryAction: PrimaryAction | null;
  cancelLabel?: string;
  canConfirm: boolean;
  canCancel: boolean;
  canPass: boolean;
  onPlay: () => void;
  onPass: () => void;
  onCancel: () => void;
}

/** 选牌、选目标和应答共用的锦囊全文。 */
function JinnangReading({ cardId, describedBy }: { cardId: string; describedBy?: string }) {
  const card = jinnangCardOf(cardId);
  const trend = useJinnangTrend();
  const expanded =
    card.effect.kind === "cityDamage" &&
    card.effect.range === "ram" &&
    ramRange(trend) > CITY_JINNANG_RANGE;
  return (
    <div
      key={cardId}
      className="match-card-reading"
      data-testid={TESTIDS.selectedJinnangText}
      role="region"
      aria-label={`${card.id}牌文`}
      aria-describedby={describedBy}
      tabIndex={0}
    >
      {/* 距离与单位一起换行，强调结算数值和额外回合。 */}
      {jinnangText(card, trend)
        .split(/(第 \d+(?:、\d+)* 格|\+?\d+(?: [点格项两])?|额外回合|城池|结算|造成|前方)/u)
        .map((part, index) =>
          index % 2 === 0 ? (
            part
          ) : (
            <span key={index} data-effect={/^(?:\+?\d|额外回合)/u.test(part) || undefined}>
              {expanded && part.endsWith(" 格") && (
                <span
                  className="match-ram-range"
                  role="math"
                  aria-label={`由 ${CITY_JINNANG_RANGE} 格扩大到`}
                >
                  {CITY_JINNANG_RANGE}→
                </span>
              )}
              {part}
            </span>
          ),
        )}
    </div>
  );
}

interface ReadingProps {
  detail?: string | CityRangeHint;
  attackStatus?: string;
  readingCardId?: string;
  scope?: JinnangScope;
  damageBonus?: number;
  stratagem?: {
    cardId: string;
    original: string;
    active: boolean;
    disabled: boolean;
    reason?: string;
    toggle: () => void;
  };
}

export function HandReading({
  cityIssue,
  preview,
  readCard,
  damageBonus,
}: {
  cityIssue?: ReadingProps["detail"];
  damageBonus: number;
  preview: RackPreviewStore;
  readCard: (
    held: ChoiceOption | undefined,
    selectedElsewhere: number,
  ) => (ReadingProps & { handIndex?: number }) | null;
}) {
  const held = useStore(preview, ({ card }) => card?.option);
  const selectedElsewhere = useStore(preview, (state) => state.selectedElsewhere);
  const reading = readCard(held, selectedElsewhere);
  if (reading === null) return null;
  return (
    <ActionReading
      key={reading.handIndex}
      {...reading}
      detail={cityIssue === undefined ? reading.detail : cityIssue}
      damageBonus={damageBonus}
    />
  );
}

export function ReactionReading({
  preview,
  selected,
}: {
  preview: RackPreviewStore;
  selected: string | undefined;
}) {
  const cardId = useStore(preview, ({ card }) => (card === null ? selected : card.cardId));
  return cardId === undefined ? null : <JinnangReading cardId={cardId} />;
}

function TargetSummary({ scope }: { scope: JinnangScope }) {
  const { confirmation, label, summary, objects, estimate } = scope;
  // 火攻从技能页确认发动，选中的目标仍和单城锦囊一样列出。
  if (confirmation?.kind === "single" || (estimate && !confirmation)) {
    const [target] = objects;
    return (
      <div className="match-target-summary">
        {!estimate && <Sym name="target" size={14} />}
        {!estimate && summary}
        <span className="match-target-object" role="group" aria-label={label}>
          <MatchSeal player={target.player} />
          {target.city}
        </span>
        {estimate && <span>{singleAttackResult(estimate)}</span>}
      </div>
    );
  }
  // 候选和逐城清单供读屏，范围选定后只在牌文上方显示起点、受击数与己城提醒。
  return (
    <div className={confirmation ? "match-target-summary" : "sr-only"}>
      {confirmation && <Sym name={confirmation.kind === "own" ? "flame" : "target"} size={14} />}
      <span>
        {summary}
        {confirmation?.kind === "own" && (
          <>
            ，
            {confirmation.cities.map((city, index) => (
              <span className="match-own-city" key={city}>
                {index === 0 && "含己城"}
                {city}
                {index < confirmation.cities.length - 1 && "、"}
              </span>
            ))}
          </>
        )}
      </span>
      {objects.length > 0 && (
        <span className={confirmation ? "sr-only" : undefined}>
          {summary && "，"}
          <span role="group" aria-label={label}>
            {objects.map(({ player, city }) => player.guohao + (city ?? "")).join("、")}
          </span>
        </span>
      )}
    </div>
  );
}

function AttackPreview({ base, bonus, wind, perCity }: NonNullable<JinnangScope["attack"]>) {
  const label = perCity ? "预计每城伤害" : "预计伤害";
  const total = base + bonus + wind;
  const sources = [
    `基础 ${base}`,
    bonus > 0 && `临阵磨枪加 ${bonus}`,
    wind > 0 && `东风已至加 ${wind}`,
    `合计 ${total} 点`,
  ].filter(Boolean);
  return (
    <span
      className="match-attack-preview"
      role="math"
      aria-label={`${label}，${sources.join("，")}`}
    >
      {perCity && "每城 "}
      <span>
        {base}
        {bonus > 0 && (
          <b>
            ＋<SpearTip />
            {bonus}
          </b>
        )}
        {wind > 0 && (
          <b className="match-attack-wind">
            ＋<Sym name="flame" size={11} />
            {wind}
          </b>
        )}
        ＝{total}
      </span>
    </span>
  );
}

export function ActionReading({
  detail,
  attackStatus,
  readingCardId,
  scope,
  damageBonus,
  stratagem,
}: ReadingProps) {
  const summaryId = useId();
  const estimate = scope?.estimate;
  const effect = readingCardId === undefined ? undefined : jinnangCardOf(readingCardId).effect;
  const sharpen =
    effect?.kind === "cityDamageBonus" &&
    detail === undefined &&
    damageBonus !== undefined &&
    damageBonus > 0
      ? { current: damageBonus, next: damageBonus + effect.amount }
      : null;
  const summary = useRef<HTMLDivElement>(null);
  const target = estimate?.sourceTileIndex;
  const issue = typeof detail === "object" ? detail.id : undefined;
  useLayoutEffect(() => {
    // 读到上一城的明细后改选，仍从本击摘要开始，不移动沙盘上的焦点。
    if (target !== undefined) summary.current!.scrollIntoView({ block: "start" });
  }, [target, issue]);
  const touch = useButtonTouch(stratagem?.active);
  return (
    <div className="match-card-action-reading">
      {stratagem !== undefined && (
        <TargetActionButton
          {...touch}
          className="match-stratagem-toggle"
          data-testid={TESTIDS.stratagemToggle}
          aria-label={`把${stratagem.original}当作${stratagem.cardId}`}
          aria-pressed={stratagem.active}
          aria-description={stratagem.reason}
          disabled={stratagem.disabled}
          onClick={stratagem.toggle}
        >
          当作{stratagem.cardId}
        </TargetActionButton>
      )}
      <div
        ref={summary}
        id={summaryId}
        role="status"
        aria-atomic="true"
        data-target={scope?.confirmation?.kind}
      >
        {scope && <TargetSummary scope={scope} />}
        {estimate && <AttackSummary {...estimate} />}
        {sharpen && (
          <span
            className="match-attack-preview"
            role="math"
            aria-label={`临阵磨枪累计 ${sharpen.current} 点，打出后 ${sharpen.next} 点`}
          >
            <b>
              <SpearTip />+{sharpen.current}→+{sharpen.next}
            </b>
          </span>
        )}
        {typeof detail !== "string" && scope?.attack && <AttackPreview {...scope.attack} />}
        {typeof detail === "object" && (
          <div key={detail.id} className="match-city-range">
            {detail.city}距你 {detail.distance} 格，
            <span>
              超出射程<span className="sr-only"> {detail.excess} 格</span>。
            </span>
            <div>{detail.advice}</div>
          </div>
        )}
        {typeof detail === "string" && <div className="match-action-copy">{detail}</div>}
        {attackStatus !== undefined && (
          <div className="match-action-copy match-attack-remaining">{attackStatus}</div>
        )}
        {stratagem?.reason !== undefined && (
          <div className="match-action-copy">
            {stratagem.cardId} · {stratagem.reason}
          </div>
        )}
      </div>
      {estimate && <AttackEstimate {...estimate} />}
      {readingCardId !== undefined && (
        <JinnangReading
          cardId={readingCardId}
          describedBy={
            detail !== undefined || attackStatus !== undefined || scope !== undefined || sharpen
              ? summaryId
              : undefined
          }
        />
      )}
    </div>
  );
}

/** 切走时不能盲提交，原位只提供回到草选的操作。 */
export function ReturnToDraft({
  tab,
  onReturn,
}: {
  tab: "jinnang" | "skills";
  onReturn: () => void;
}) {
  const touch = useButtonTouch(tab);
  return (
    <div className="match-card-actions">
      <div className="match-card-action-buttons">
        <TargetActionButton
          {...touch}
          variant="primary"
          data-testid={TESTIDS.actionbarReturn}
          onClick={onReturn}
        >
          {tab === "jinnang" ? "返回锦囊" : "返回技能"}
        </TargetActionButton>
      </div>
    </div>
  );
}

export function ActionBar({
  preview,
  targeting,
  primaryAction,
  cancelLabel,
  canConfirm,
  canCancel,
  canPass,
  onPlay,
  onPass,
  onCancel,
}: ActionBarProps) {
  const held = useStore(preview, ({ card }) => card?.option);
  if (held !== undefined) {
    if (!targeting) primaryAction = heldCardAction(held);
    cancelLabel = "取消";
    canConfirm = false;
    canCancel = false;
  }
  const touch = useButtonTouch(primaryAction === null ? canPass : canConfirm);
  return (
    <div data-testid={TESTIDS.actionbar} className="match-card-actions">
      <div className="match-card-action-buttons">
        {cancelLabel !== undefined && (
          <TargetActionButton
            {...touch}
            data-testid={TESTIDS.actionbarCancel}
            disabled={!canCancel}
            onClick={onCancel}
          >
            {cancelLabel}
          </TargetActionButton>
        )}
        {primaryAction === null ? (
          <TargetActionButton
            key="pass"
            {...touch}
            variant="commit"
            data-testid={TESTIDS.actionbarPass}
            disabled={!canPass}
            onClick={onPass}
          >
            结束出牌
          </TargetActionButton>
        ) : (
          <TargetActionButton
            {...touch}
            variant={primaryAction.variant}
            data-testid={targeting ? TESTIDS.actionbarTarget : TESTIDS.actionbarPlay}
            disabled={!canConfirm}
            onClick={onPlay}
          >
            {primaryAction.label}
          </TargetActionButton>
        )}
      </div>
    </div>
  );
}
