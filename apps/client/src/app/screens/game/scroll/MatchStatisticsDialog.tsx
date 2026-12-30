// 组件收口:ui/dialog、ui/scroll-area、ui/native-select 与 Base UI 页签、按钮。
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { useMemo, useState, type CSSProperties } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { NativeSelect } from "@app/components/ui/native-select";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { checkpointGameDiagnostics } from "@app/game-diagnostics";
import { captureFailureMessage } from "@app/game-diagnostic-record";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import {
  GameDiagnosticDialog,
  type CurrentDiagnosticGame,
} from "@app/screens/shared/GameDiagnosticDialog";
import type { SnapshotPlayer } from "@app/store/gameStore";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import type { LogEvent } from "@dafung/core/engine/model";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import {
  formatStatistic,
  STATISTICS_CATEGORIES,
  statisticValue,
  type StatisticsCategory,
  type StatisticsMetric,
} from "./match-statistics-metrics";
import { SCROLL_TESTIDS as T } from "./testids";
import { VictoryTurnsDialog } from "./VictoryTurnsDialog";

export type StatisticsView = { seat: number | null } | null;

type MatchStatisticsDialogProps = {
  gameId: string;
  log: readonly LogEvent[];
  cities: SeatBoard["cities"];
  statistics: MatchStatistics;
  players: readonly SnapshotPlayer[];
  selfSeat: number;
  view: StatisticsView;
  onViewChange: (view: StatisticsView) => void;
};

const categories = Object.entries(STATISTICS_CATEGORIES) as [
  StatisticsCategory,
  { label: string },
][];

function StatisticsSeal({ player }: { player: SnapshotPlayer }) {
  const { fill, ink } = playerSealPaint(player.colorIndex);
  return (
    <span
      className="match-statistics-seal"
      data-bankrupt={player.isBankrupt || undefined}
      style={{ backgroundColor: rgba(fill), color: rgba(ink) }}
    >
      {player.guohao}
    </span>
  );
}

/** 终榜与全桌对照都按最高值等比绘制，全为零时只留底槽。 */
export function StatisticsBar({
  value,
  maximum,
  color,
}: {
  value: number;
  maximum: number;
  color?: string;
}) {
  return (
    <span className="match-statistics-track" aria-hidden="true">
      <span
        style={{
          backgroundColor: color,
          transform: `scaleX(${maximum > 0 ? value / maximum : 0})`,
        }}
      />
    </span>
  );
}

function StatisticsComparison({
  players,
  statistics,
  category,
  metric,
  selfSeat,
  touch,
  onSeat,
}: Pick<MatchStatisticsDialogProps, "players" | "statistics" | "selfSeat"> & {
  touch: ReturnType<typeof useButtonTouch>;
  category: StatisticsCategory;
  metric: StatisticsMetric;
  onSeat: (seat: number) => void;
}) {
  const [key, label, unit] = metric;
  const ranked = statistics.seats
    .map((entry, seat) => ({ seat, value: statisticValue(entry, category, key) }))
    .sort((first, second) => second.value - first.value);
  const maximum = ranked[0].value;
  return (
    <ol
      aria-label={label}
      className="match-statistics-chart"
      style={{ "--statistics-rows": Math.ceil(ranked.length / 2) } as CSSProperties}
    >
      {ranked.map(({ seat, value }) => (
        <li key={players[seat].id}>
          <Button
            {...touch}
            data-testid={T.statisticsChartSeat(seat)}
            className="match-statistics-chart-row"
            data-self={seat === selfSeat || undefined}
            aria-label={`${players[seat].guohao}${players[seat].isBankrupt ? "，破产" : ""} ${label} ${formatStatistic(value, unit)}，查看明细`}
            onClick={() => onSeat(seat)}
          >
            <StatisticsSeal player={players[seat]} />
            <StatisticsBar value={value} maximum={maximum} />
            <span key={value} className="match-statistics-value">
              {value}
            </span>
          </Button>
        </li>
      ))}
    </ol>
  );
}

export function MatchStatisticsDialog({
  gameId,
  log,
  cities,
  statistics,
  players,
  selfSeat,
  view,
  onViewChange,
}: MatchStatisticsDialogProps) {
  const [comparisonCategory, setComparisonCategory] = useState<StatisticsCategory>("city");
  const [detailCategory, setDetailCategory] = useState<StatisticsCategory | null>(null);
  const [metrics, setMetrics] = useState<Partial<Record<StatisticsCategory, string>>>({});
  const [diagnostic, setDiagnostic] = useState<CurrentDiagnosticGame | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const tiles = useMemo(() => cities.map(({ tile }) => tile), [cities]);
  const touch = useButtonTouch(
    view === null || diagnostic !== null || reviewing ? false : view.seat,
  );
  if (view === null) return null;
  const { seat } = view;
  const setSeat = (index: number) => onViewChange({ seat: index });
  // 单席从当前对照维度打开，换席沿用明细页签，返回时放下临时选择。
  const category = detailCategory === null ? comparisonCategory : detailCategory;
  const setCategory = seat === null ? setComparisonCategory : setDetailCategory;
  const current = STATISTICS_CATEGORIES[category];
  const panels: readonly { label: string; metrics: readonly StatisticsMetric[] }[] = current.panels;
  const metricKey = metrics[category] ?? panels[0].metrics[0][0];
  const metric = panels.flatMap((panel) => panel.metrics).find(([key]) => key === metricKey);
  if (metric === undefined) throw new Error(`对局统计缺少对照指标 ${category}/${metricKey}`);
  const back = () => {
    setDetailCategory(null);
    onViewChange(seat === null ? null : { seat: null });
  };
  const openDiagnostic = () => {
    const captureError = captureFailureMessage(checkpointGameDiagnostics(gameId));
    setDiagnostic({ gameId, captureError });
  };
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open, details) => {
        if (open) return;
        if (seat !== null) details.cancel();
        back();
      }}
    >
      <DialogContent
        className="match-statistics"
        data-testid={T.statisticsDialog}
        inert={diagnostic !== null || reviewing}
        initialFocus={false}
        aria-label="对局统计"
      >
        <header className="match-statistics-header">
          <Button {...touch} className="note-btn" data-testid={T.statisticsBack} onClick={back}>
            {seat === null ? "终榜" : "全桌"}
          </Button>
          <DialogTitle className="match-statistics-title">
            {seat === null ? "对局统计" : players[seat].guohao}
          </DialogTitle>
          {seat === null ? (
            <Button
              {...touch}
              className="note-btn"
              data-testid={T.statisticsDiagnostic}
              onClick={openDiagnostic}
            >
              对局诊断
            </Button>
          ) : (
            <span className="match-statistics-unit">实际回合 {statistics.seats[seat].turns}</span>
          )}
        </header>
        {seat !== null && (
          <div className="match-statistics-seats" role="group" aria-label="切换玩家">
            {players.map((player, index) => (
              <Button
                key={player.id}
                {...touch}
                className="match-statistics-choice"
                data-testid={T.statisticsChooseSeat(index)}
                aria-pressed={seat === index}
                aria-label={`${player.guohao}${player.isBankrupt ? "，破产" : ""}`}
                onClick={() => setSeat(index)}
              >
                <StatisticsSeal player={player} />
              </Button>
            ))}
          </div>
        )}
        <Tabs.Root
          className="match-statistics-tabs"
          value={category}
          onValueChange={(value) => setCategory(value as StatisticsCategory)}
        >
          <Tabs.List className="match-statistics-categories" aria-label="统计维度">
            {categories.map(([id, entry]) => (
              <Tabs.Tab
                key={id}
                {...touch}
                className="match-statistics-choice"
                value={id}
                data-testid={T.statisticsCategory(id)}
              >
                {entry.label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value={category} className="match-statistics-panel">
            {seat === null ? (
              <>
                <div className="match-statistics-measure">
                  <NativeSelect
                    aria-label="对比指标"
                    data-testid={T.statisticsMetric}
                    value={metricKey}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setMetrics((previous) => ({ ...previous, [category]: value }));
                    }}
                  >
                    {panels.map((panel) => (
                      <optgroup key={panel.label} label={panel.label}>
                        {panel.metrics.map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </NativeSelect>
                  <span className="match-statistics-unit">单位 {metric[2]}</span>
                  <Button
                    {...touch}
                    className="note-btn min-h-(--touch-target) shrink-0 px-3 font-brush text-sm"
                    data-testid={T.statisticsTurns}
                    onClick={() => setReviewing(true)}
                  >
                    关键回合
                  </Button>
                </div>
                <ScrollArea className="match-statistics-scroll">
                  <StatisticsComparison
                    players={players}
                    statistics={statistics}
                    category={category}
                    metric={metric}
                    selfSeat={selfSeat}
                    touch={touch}
                    onSeat={setSeat}
                  />
                </ScrollArea>
              </>
            ) : (
              <ScrollArea className="match-statistics-scroll">
                <div className="match-statistics-detail" data-testid={T.statisticsDetail}>
                  {panels.map((panel) => (
                    <section key={panel.label} className="match-statistics-detail-group">
                      <h3>{panel.label}</h3>
                      <dl>
                        {panel.metrics.map(([key, label, unit]) => (
                          <div key={key}>
                            <dt>{label}</dt>
                            <dd>
                              {formatStatistic(
                                statisticValue(statistics.seats[seat], category, key),
                                unit,
                              )}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </section>
                  ))}
                </div>
              </ScrollArea>
            )}
          </Tabs.Panel>
        </Tabs.Root>
      </DialogContent>
      {reviewing && (
        <VictoryTurnsDialog log={log} tiles={tiles} onClose={() => setReviewing(false)} />
      )}
      {diagnostic !== null && (
        <GameDiagnosticDialog
          current={diagnostic}
          onClose={() => setDiagnostic(null)}
          onBack={() => setDiagnostic(null)}
          backLabel="返回统计"
        />
      )}
    </Dialog>
  );
}
