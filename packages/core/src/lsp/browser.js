// 浏览器语言服务器入口：服务端运行在当前线程，通过 MessagePort 与 LSP 客户端通信，Dafny 运行在 Web Worker 中。
import {
  BrowserMessageReader,
  BrowserMessageWriter,
  createConnection,
  ResponseError,
} from 'vscode-languageserver/browser'
import { createVerifier } from '../browser.js'
import { 启动语言服务器 } from './server.js'

export function startBrowserLanguageServer(port, 选项 = {}) {
  let { runtimeUrl, onProgress, files, rootUri, debounceMs } = 选项
  let 连接 = createConnection(new BrowserMessageReader(port), new BrowserMessageWriter(port))
  启动语言服务器(连接, {
    ResponseError,
    createVerifier: () => createVerifier({ runtimeUrl, onProgress }),
    readFile: async () => null,
    files,
    rootUri,
    debounceMs,
  })
  连接.listen()
}
