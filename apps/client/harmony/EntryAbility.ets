import { RustAbility } from '@ohos-rs/ability'
import { window } from '@kit.ArkUI'

export default class EntryAbility extends RustAbility {
  public moduleName: string = 'dafung'
  public defaultPage: boolean = false

  async onWindowStageCreate(stage: window.WindowStage): Promise<void> {
    const main = stage.getMainWindowSync()
    // 首页首帧就用全屏尺寸，进出沙盘不再切换系统栏。
    await main.setWindowLayoutFullScreen(true)
    await main.setSpecificSystemBarEnabled('status', false, false)
    await main.setSpecificSystemBarEnabled('navigationIndicator', false, false)
    await main.setWindowKeepScreenOn(true)
    await super.onWindowStageCreate(stage)
    await stage.loadContent('pages/Index')
  }
}
