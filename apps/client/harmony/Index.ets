import { DefaultXComponent } from '@ohos-rs/ability'
import { common } from '@kit.AbilityKit'
import { webview } from '@kit.ArkWeb'
import { DiagnosticSave } from './DiagnosticSave'

@Entry
@Component
struct Index {
  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext
    AppStorage.setOrCreate('dafung.diagnostic', new DiagnosticSave(context))
  }

  // 页面有弹窗或可退的操作时，现有返回栈会取消事件。首页交还系统后台。
  onBackPress(): boolean {
    const controller = AppStorage.get<webview.WebviewController>('dafung.controller')
    if (controller === undefined) return false
    this.dispatchBack(controller)
    return true
  }

  private async dispatchBack(controller: webview.WebviewController): Promise<void> {
    const unhandled = await controller.runJavaScript(
      "window.dispatchEvent(new Event('dafung-harmony-back', { cancelable: true }))"
    )
    if (unhandled === 'true') {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext
      await context.moveAbilityToBackground()
    }
  }

  aboutToDisappear(): void {
    const controller = AppStorage.get<webview.WebviewController>('dafung.controller')
    if (controller !== undefined) controller.deleteJavaScriptRegister('DafungDiagnostic')
    AppStorage.delete('dafung.diagnostic')
    AppStorage.delete('dafung.controller')
  }

  build() {
    Column() {
      DefaultXComponent()
    }.width('100%').height('100%')
  }
}
