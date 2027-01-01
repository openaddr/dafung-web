import { common } from '@kit.AbilityKit'
import { taskpool, util } from '@kit.ArkTS'
import { webview } from '@kit.ArkWeb'
import { fileIo, picker } from '@kit.CoreFileKit'

// 编码、文件读写和校验都在工作线程做。只打开本次选择器返回的 URI。
@Concurrent
function writeDiagnostic(uri: string, content: string): number {
  const bytes = util.TextEncoder.create().encodeInto(content)
  const output = fileIo.openSync(uri, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC)
  try {
    let written = 0
    while (written < bytes.byteLength) {
      const data = written === 0 ? bytes.buffer : bytes.buffer.slice(written)
      const count = fileIo.writeSync(output.fd, data)
      if (count <= 0) throw new Error('诊断文件写入中断')
      written += count
    }
  } finally {
    fileIo.closeSync(output)
  }

  const input = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY)
  try {
    const buffer = new Uint8Array(64 * 1024)
    let checked = 0
    while (true) {
      const count = fileIo.readSync(input.fd, buffer.buffer)
      if (count === 0) break
      if (checked + count > bytes.byteLength) throw new Error('回读校验失败，文件超出预期大小')
      for (let i = 0; i < count; i++) {
        if (buffer[i] !== bytes[checked + i]) throw new Error('回读校验失败，文件内容不符')
      }
      checked += count
    }
    if (checked !== bytes.byteLength) throw new Error('回读校验失败，文件不完整')
    return checked
  } finally {
    fileIo.closeSync(input)
  }
}

interface SavedDiagnostic {
  path: string
  bytes: number
}

interface SaveFailure {
  error: string
}

export class DiagnosticSave {
  private context: common.UIAbilityContext
  private saving: boolean = false

  constructor(context: common.UIAbilityContext) {
    this.context = context
  }

  // 通过 ArkWeb 的同步方法列表返回 Promise，结果统一用字符串传回页面。
  async save(fileName: string, content: string, length: number): Promise<string> {
    try {
      const controller = AppStorage.get<webview.WebviewController>('dafung.controller')!
      const url = controller.getLastJavascriptProxyCallingFrameUrl()
      if (url !== 'tauri://localhost' && url !== 'tauri://localhost/' && url !== 'tauri://localhost/index.html') {
        throw new Error('仅允许游戏页面保存诊断文件')
      }
      if (this.saving) throw new Error('正在保存诊断文件')
      if (!/^dafung-(diag|focus)-[a-zA-Z0-9._-]+\.txt$/.test(fileName)) {
        throw new Error('诊断文件名无效')
      }
      if (!length || content.length !== length) throw new Error('诊断内容为空或传输不完整')
      this.saving = true
      try {
        const options = new picker.DocumentSaveOptions()
        options.newFileNames = [fileName]
        const uris = await new picker.DocumentViewPicker(this.context).save(options)
        if (uris.length === 0) return 'null'
        const path = uris[0]
        const bytes = await taskpool.execute(writeDiagnostic, path, content) as number
        const result: SavedDiagnostic = { path, bytes }
        return JSON.stringify(result)
      } finally {
        this.saving = false
      }
    } catch (error) {
      const failure: SaveFailure = { error: (error as Error).message }
      return JSON.stringify(failure)
    }
  }
}
