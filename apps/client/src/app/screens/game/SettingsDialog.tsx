// 设置使用 ui/dialog、ui/switch 和 ui/slider。托管开关取本席权限及权威回读。
import { Button } from "@base-ui/react/button";
import { memo, useId, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { useDialogButtonTouch } from "@app/components/ui/dialog-controls";
import { Slider } from "@app/components/ui/slider";
import { Switch } from "@app/components/ui/switch";
import { ManualModal } from "@app/screens/manual/ManualModal";
import { formatMoney } from "@dafung/core/engine/money";
import { useAudio } from "@app/fx/AudioProvider";
import { useGameStore } from "@app/store/gameStore";
import { getController } from "@app/controllers/registry";
import {
  GameDiagnosticDialog,
  type CurrentDiagnosticGame,
} from "@app/screens/shared/GameDiagnosticDialog";
import { Sym } from "@app/screens/shared/Sym";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { VERSION } from "../../../version";
import { TESTIDS } from "./testids";
import "./settings-dialog.css";

interface SettingsDialogProps {
  targetNetWorth: number;
  onClose: () => void;
  onOpenOverview: () => void;
  onOpenJinnangPiles: () => void;
  onOpenWarReport: () => void;
  children?: ReactNode;
  /** 与系统返回共用 GameScreen 的离局确认。 */
  onGoHome: () => void;
  onCaptureDiagnostic?: (gameId: string) => Promise<void>;
}

function SettingsSwitchRow({
  label,
  testid,
  checked,
  disabled,
  decisionPoint,
  onCheckedChange,
}: {
  label: string;
  testid: string;
  checked: boolean;
  disabled?: boolean;
  decisionPoint?: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  const controlId = useId();
  const labelId = `${controlId}-label`;
  const touch = useDialogButtonTouch(disabled ? null : (decisionPoint ?? checked));
  return (
    <div className="settings-row settings-control settings-switch">
      <label {...touch} id={labelId} htmlFor={controlId} aria-disabled={disabled}>
        {label}
      </label>
      <Switch
        {...touch}
        id={controlId}
        aria-labelledby={labelId}
        className="z-1"
        data-testid={testid}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

/** 回调引用稳定，快照只订阅局 ID，演出中设置不会随每拍同步重渲染。 */
export const SettingsDialog = memo(function SettingsDialog({
  targetNetWorth,
  onClose,
  onOpenOverview,
  onOpenJinnangPiles,
  onOpenWarReport,
  children,
  onGoHome,
  onCaptureDiagnostic,
}: SettingsDialogProps) {
  const audio = useAudio();
  const music = audio?.music;
  const controller = getController();
  const autopilot = useGameStore((s) => s.seatView?.autopilot);
  const canChangeAutopilot = useGameStore((s) => s.seatView?.autopilotInteractive === true);
  const gameId = useGameStore((s) => s.snapshot?.gameId);
  const [diagnostic, setDiagnostic] = useState<CurrentDiagnosticGame | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const closeDiagnostic = () => setDiagnostic(null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-testid={TESTIDS.settingsDialog}
        initialFocus={false}
        className="settings-panel settings-dialog"
      >
        <header className="settings-panel-heading" data-dialog-heading>
          <DialogTitle className="settings-panel-title">对局设置</DialogTitle>
        </header>
        <div className="settings-options" data-peek-scroll>
          <Button
            data-testid={TESTIDS.settingsOverview}
            className="settings-row settings-control settings-action"
            aria-haspopup="dialog"
            onClick={onOpenOverview}
          >
            玩家详情
            <span className="settings-summary">目标身价 {formatMoney(targetNetWorth)}</span>
            <Sym name="expand" size={13} className="rotate-[-90deg] text-gold" />
          </Button>
          {audio && (
            <SettingsSwitchRow
              label="音效"
              testid={TESTIDS.settingsSfx}
              checked={!audio.muted}
              onCheckedChange={audio.toggleMuted}
            />
          )}
          {music !== undefined && music !== null && (
            <>
              <SettingsSwitchRow
                label="背景音乐"
                testid={TESTIDS.settingsMusic}
                checked={music.enabled}
                onCheckedChange={music.setEnabled}
              />
              <div className="settings-row settings-control settings-music-volume">
                <span aria-hidden="true">音量</span>
                <Slider
                  label="背景音乐音量"
                  value={music.volume}
                  onValueChange={music.setVolume}
                  disabled={!music.enabled}
                  data-testid={TESTIDS.settingsMusicVolume}
                />
                <span className="settings-music-volume-value">{music.volume}%</span>
              </div>
            </>
          )}
          {controller !== null && autopilot !== undefined && (
            <SettingsSwitchRow
              label="托管"
              testid={TESTIDS.settingsAutopilot}
              checked={autopilot.on}
              disabled={!canChangeAutopilot}
              decisionPoint={autopilot.decisionPoint}
              onCheckedChange={(next) => controller.setAutoPilot(next, autopilot.decisionPoint)}
            />
          )}
          <Button
            data-testid={TESTIDS.settingsJinnangPiles}
            className="settings-row settings-control settings-action"
            aria-haspopup="dialog"
            onClick={onOpenJinnangPiles}
          >
            牌库与弃牌
            <Sym name="expand" size={13} className="rotate-[-90deg] text-gold" />
          </Button>
          <Button
            data-testid={TESTIDS.settingsWarReport}
            className="settings-row settings-control settings-action"
            onClick={onOpenWarReport}
          >
            战报
            <Sym name="expand" size={13} className="rotate-[-90deg] text-gold" />
          </Button>
          <Button
            data-testid={TESTIDS.settingsManual}
            className="settings-row settings-control settings-action"
            onClick={() => setManualOpen(true)}
          >
            手册
            <Sym name="expand" size={13} className="rotate-[-90deg] text-gold" />
          </Button>
          {gameId !== undefined && onCaptureDiagnostic !== undefined && (
            <Button
              data-testid={TESTIDS.settingsDiagnostic}
              className="settings-row settings-control settings-action"
              onClick={() => {
                // 从点击拍发起一次采集，诊断面板等它完成再读摘要。
                const captureError = Promise.resolve()
                  .then(() => onCaptureDiagnostic(gameId))
                  .then(
                    () => null,
                    (error: unknown) => (error instanceof Error ? error.message : String(error)),
                  );
                setDiagnostic({ gameId, captureError });
              }}
            >
              对局诊断
              <Sym name="expand" size={13} className="rotate-[-90deg] text-gold" />
            </Button>
          )}
          <Button
            data-testid={TESTIDS.settingsHome}
            className="settings-row settings-control settings-action settings-leave"
            onClick={onGoHome}
          >
            回到主页
            <Sym name="expand" size={13} className="rotate-[-90deg]" />
          </Button>
          <div className="settings-row settings-version">
            <span>版本</span>
            <span>{VERSION}</span>
          </div>
        </div>
        <RoundClose />
      </DialogContent>
      {children}
      <ManualModal open={manualOpen} onClose={() => setManualOpen(false)} />
      {diagnostic !== null && diagnostic.gameId === gameId && (
        <GameDiagnosticDialog
          current={diagnostic}
          onClose={closeDiagnostic}
          onBack={closeDiagnostic}
        />
      )}
    </Dialog>
  );
});
