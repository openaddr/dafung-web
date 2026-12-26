// 单机与联机共用的房间节拍（毫秒），独立于客户端演出倍率。技能时机见 timing.ts。

/** 真人进入 Roll 相位后，房间自动提交掷骰命令前的等待时间。 */
export const AUTO_ROLL_DELAY_MS = 1000;

/** 托管每步之间让出执行权，在下一步前复查座位是否仍托管。 */
export const AUTOPILOT_STEP_MS = 2000;

/** 电脑每步的决策间隔。两端通过 RoomRegistryOptions.botStepMs 注入（ADR-0061）。 */
export const BOT_STEP_MS = 3000;

/** 单机的电脑或托管决策停滞时，房间等候这段时间再将对局作废。 */
export const STALL_ABORT_MS = 30_000;
