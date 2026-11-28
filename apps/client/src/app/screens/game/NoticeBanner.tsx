import { useFxStore } from "@app/fx/fxStore";
import { TESTIDS } from "./testids";
import { WaitingBar, type WaitingBarProps } from "./WaitingBar";
import "./notice-banner.css";

/** 沙盘的临时知会和常驻掷骰锚点。回合身份与轮次由顶栏显示。 */
export function NoticeBanner(props: WaitingBarProps) {
  const notice = useFxStore((s) => s.notice);
  const marchInProgress = useFxStore(
    (s) => s.marchReadout !== null && s.marchReadout.stage !== "arrived",
  );
  return (
    <div className="notice-slot" data-testid={TESTIDS.noticeBanner}>
      {notice === null && !marchInProgress && <WaitingBar {...props} />}
      {notice?.kind === "halt" && (
        <div
          key={notice.id}
          className="fx-halt-banner"
          style={{ ["--player-color" as string]: notice.color }}
        >
          <span className="fx-halt-title">驻跸</span>
          <span className="fx-halt-sub">
            【{notice.guohao}】入「{notice.cityName}」·补给入帐
          </span>
        </div>
      )}
      <div className="dice-sign-anchor" data-testid={TESTIDS.diceSignAnchor} />
    </div>
  );
}
