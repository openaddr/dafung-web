import { Button } from "@base-ui/react/button";
import { Input } from "@base-ui/react/input";
import { useId, useRef, useState } from "react";
import type { SeatConfig } from "@dafung/core/engine/authority";
import type { MapSource } from "@dafung/core/engine/map-source";
import {
  isSingleCjk,
  MAX_SEAT_COUNT,
  MIN_SEAT_COUNT,
  STANDARD_SEAT_COUNT,
} from "@dafung/core/engine/constants";
import { formatMoney } from "@dafung/core/engine/money";
import { playerColor, playerSealText, rgba } from "@dafung/core/engine/theme";
import { getMapSource } from "@app/map-sources";
import { useScreenBack } from "@app/hooks/dialog-stack";
import { SegmentedSelect } from "@app/screens/shared/SegmentedSelect";
import { Stepper } from "@app/screens/shared/Stepper";
import { Sym } from "@app/screens/shared/Sym";
import { cn } from "@app/utils/cn";
import { GuohaoPicker } from "./GuohaoPicker";
import { MapSelectPanel } from "./MapSelectPanel";
import {
  DEFAULT_GUOHAO,
  DEFAULT_TARGET_NET_WORTH,
  TARGET_OPTIONS,
  defaultSetupSeats,
} from "./setup-defaults";
import { TID } from "./testids";
import { useMapName } from "./useMapName";
import "./setup.css";

export interface SetupConfig {
  seats: SeatConfig[];
  targetNetWorth: number;
  mapId: string;
  /** 骰子种子由接线方解析后注入。 */
  seed?: number;
}

interface SoloSetupScreenProps {
  onStart: (config: SetupConfig) => Promise<boolean>;
  onBack: () => void;
  mapId: string | null;
  mapSource?: MapSource;
  /** 确认换图后回传地图 id，由接线方记忆。 */
  onMapChange?: (mapId: string) => void;
}

/** 单机起兵后记录的国号，也是联机预设。 */
export const GUOHAO_PREF_KEY = "dafung.guohao";

export function SoloSetupScreen({
  onStart,
  onBack,
  mapId,
  mapSource = getMapSource(),
  onMapChange,
}: SoloSetupScreenProps) {
  const [seatCount, setSeatCount] = useState(STANDARD_SEAT_COUNT);
  const [target, setTarget] = useState(DEFAULT_TARGET_NET_WORTH);
  const [guohao, setGuohao] = useState(
    () => localStorage.getItem(GUOHAO_PREF_KEY) ?? DEFAULT_GUOHAO,
  );
  const [pickedMap, setPickedMap] = useState<string | null>(null);
  const currentMap = pickedMap === null ? mapId : pickedMap;
  const [showMapSelect, setShowMapSelect] = useState(false);
  const [busy, setBusy] = useState(false);
  const starting = useRef(false);
  useScreenBack(() => {
    if (!starting.current) onBack();
  });
  const guohaoInputId = useId();
  // 打开字盘时收起输入法，让系统返回键交给字盘。
  const guohaoInputRef = useRef<HTMLInputElement>(null);
  const guohaoHelpId = useId();
  const mapName = useMapName(mapSource, currentMap);
  const trimmedGuohao = guohao.trim();
  const guohaoInvalid = !isSingleCjk(trimmedGuohao);
  const seats = defaultSetupSeats(trimmedGuohao, seatCount);

  const start = async () => {
    if (currentMap === null || starting.current) return;
    starting.current = true;
    setBusy(true);
    try {
      const started = await onStart({
        seats,
        targetNetWorth: target,
        mapId: currentMap,
      });
      if (started) localStorage.setItem(GUOHAO_PREF_KEY, trimmedGuohao);
    } finally {
      starting.current = false;
      setBusy(false);
    }
  };

  return (
    <main data-testid={TID.screen} className="su-root bg-bg font-wenkai text-paper">
      <div className="su-wrap">
        <header className="su-header">
          <Button
            data-testid={TID.backTop}
            aria-label="返回首页"
            disabled={busy}
            onClick={onBack}
            className="note-btn flex size-(--touch-target) items-center justify-center rounded-[3px]"
          >
            <Sym name="back" size={16} />
          </Button>
          <h1 className="su-title font-title">单机模式</h1>
        </header>

        <div className="su-card note-card">
          <div className="su-content" inert={busy}>
            <section className="su-column su-config" aria-label="对局配置">
              <h2 className="su-section-title">对局配置</h2>

              <div className="su-config-row">
                <span className="text-paper-dim">地图</span>
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    key={currentMap}
                    data-testid={TID.currentMapName}
                    className="setup-readout min-w-0 flex-1 wrap-anywhere"
                  >
                    {mapName}
                  </span>
                  <Button
                    aria-label="更换地图"
                    data-testid={TID.selectMap}
                    onClick={() => setShowMapSelect(true)}
                    className="su-secondary note-btn shrink-0 font-brush"
                  >
                    更换
                  </Button>
                </div>
              </div>

              <div className="su-config-row">
                <span className="text-paper-dim">玩家数</span>
                <Stepper
                  testid={TID.seatCount}
                  ariaLabel="玩家数"
                  value={seatCount}
                  min={MIN_SEAT_COUNT}
                  max={MAX_SEAT_COUNT}
                  onChange={setSeatCount}
                />
              </div>

              <div className="su-config-row su-target">
                <span className="text-paper-dim">目标身价</span>
                <SegmentedSelect
                  testid={TID.target}
                  ariaLabel="目标身价"
                  value={target}
                  onChange={(value) => {
                    if (value === target) return;
                    setTarget(value);
                  }}
                  options={TARGET_OPTIONS.map(({ value, label }) => ({
                    value,
                    label: (
                      <span className="su-target-label">
                        <span>{label}</span>
                        <span className="font-wenkai text-xs tabular-nums">
                          {formatMoney(value)}
                        </span>
                      </span>
                    ),
                  }))}
                />
              </div>
            </section>

            <section className="su-column" aria-label="国号与座次">
              <div className="su-identity">
                <label htmlFor={guohaoInputId} className="text-paper-dim">
                  国号
                </label>
                <Input
                  ref={guohaoInputRef}
                  id={guohaoInputId}
                  data-testid={TID.seatGuohaoInput(0)}
                  type="text"
                  maxLength={1}
                  value={guohao}
                  onInput={(event) => setGuohao(event.currentTarget.value)}
                  aria-invalid={guohaoInvalid}
                  aria-describedby={guohaoHelpId}
                  className="su-guohao-input font-brush"
                />
                <GuohaoPicker
                  value={trimmedGuohao}
                  onChoose={setGuohao}
                  onOpen={() => guohaoInputRef.current?.blur()}
                />
              </div>
              <p id={guohaoHelpId} className="su-guohao-help" aria-live="polite">
                {guohaoInvalid ? (
                  <span data-testid={TID.guohaoError} className="text-danger">
                    国号需为单个汉字
                  </span>
                ) : (
                  "起兵后记住国号，联机同用"
                )}
              </p>

              <h2 className="su-section-title su-seat-heading">座次</h2>
              <ol className="su-seat-grid">
                {seats.map((seat, index) => (
                  <li
                    key={seat.name}
                    data-testid={TID.seatRow(index)}
                    data-human={seat.isBot ? undefined : ""}
                    className="su-seat-card"
                    style={{
                      ["--pc" as string]: rgba(playerColor(index)),
                      ["--pc-seal" as string]: rgba(playerSealText(index)),
                    }}
                  >
                    <span className="su-seat-pseal font-title">{index + 1}</span>
                    {seat.isBot ? (
                      <span data-testid={TID.seatGuohaoInput(index)} className="text-paper-dim">
                        待分配
                      </span>
                    ) : (
                      <span className="su-seat-guohao font-brush">{seat.guohao}</span>
                    )}
                    <span data-testid={TID.seatType(index)} className="su-seat-type">
                      {seat.isBot ? "电脑" : "真人"}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          </div>

          <footer className="su-actions">
            <Button
              data-testid={TID.startGame}
              onClick={() => void start()}
              disabled={currentMap === null || guohaoInvalid || busy}
              className={cn("ink-btn su-start font-brush", busy && "su-busy")}
            >
              {busy ? "调兵遣将中…" : "起兵"}
            </Button>
          </footer>
        </div>
      </div>

      {showMapSelect && (
        <MapSelectPanel
          mapSource={mapSource}
          currentMapId={currentMap}
          onConfirm={(id) => {
            setPickedMap(id);
            setShowMapSelect(false);
            onMapChange?.(id);
          }}
          onCancel={() => setShowMapSelect(false)}
        />
      )}
    </main>
  );
}
