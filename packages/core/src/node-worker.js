import { parentPort, workerData } from 'node:worker_threads'
import { init } from 'z3-solver'
import { 执行SMT } from './z3-eval.js'

if (parentPort === null) throw new Error('Dafny worker requires a parent port.')

let [{ dotnet }, { em, Z3 }] = await Promise.all([import(new URL('_framework/dotnet.js', workerData).href), init()])
let 上下文列表 = new Map()
let 运行时 = await dotnet.create()
运行时.setModuleImports('dafnyZ3', {
  async evaluate(求解器, 代码) {
    let 上下文 = 上下文列表.get(求解器)
    if (上下文 === undefined) {
      let 配置 = Z3.mk_config()
      try {
        上下文 = Z3.mk_context_rc(配置)
        上下文列表.set(求解器, 上下文)
      } finally {
        Z3.del_config(配置)
      }
    }
    return 执行SMT(em, 上下文, 代码)
  },
  close(求解器) {
    let 上下文 = 上下文列表.get(求解器)
    if (上下文 === undefined) return
    Z3.del_context(上下文)
    上下文列表.delete(求解器)
  },
})

let { mainAssemblyName } = 运行时.getConfig()
await 运行时.runMain(mainAssemblyName, [])
let { DafnyBrowser } = await 运行时.getAssemblyExports(mainAssemblyName)

parentPort.on('message', async ({ id, operation, source, timeLimitSeconds, counterexamples }) => {
  try {
    let 结果
    if (operation === 'compile') 结果 = await DafnyBrowser.BrowserApi.CompileToJs(source)
    else if (operation === 'symbols') 结果 = await DafnyBrowser.BrowserApi.Symbols(source)
    else 结果 = await DafnyBrowser.BrowserApi.VerifyFull(source, timeLimitSeconds, counterexamples, false, false)
    parentPort.postMessage({ id, ok: true, result: JSON.parse(结果) })
  } catch (错误) {
    parentPort.postMessage({ id, ok: false, error: String(错误) })
  } finally {
    for (let 上下文 of 上下文列表.values()) Z3.del_context(上下文)
    上下文列表.clear()
  }
})
parentPort.postMessage({ type: 'ready' })
