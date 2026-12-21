import { createDafny } from '../runtime/dafny-browser.js'
import { 创建会话 } from './verification-session.js'

/** Opens an isolated WASM runtime. */
export async function 打开验证器(创建工作线程, 选项) {
  let 工作线程
  let 验证器
  try {
    验证器 = await createDafny({
      baseUrl: 选项.runtimeUrl,
      maxRespawns: 0,
      onProgress: 选项.onProgress,
      workerFactory: (地址) => {
        工作线程 = 创建工作线程(地址)
        return 工作线程
      },
    })
  } catch (错误) {
    工作线程?.terminate()
    throw 错误
  }
  return 创建会话(验证器.verify, 验证器.terminate, {
    compileToJs: 验证器.compileToJs,
    symbols: 验证器.symbols,
    completions: 验证器.completions,
    cancel: 验证器.cancel,
  })
}
