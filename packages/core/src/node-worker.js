import { parentPort, workerData } from 'node:worker_threads'
import { init } from 'z3-solver'
import { 创建求解器表 } from './z3-solvers.js'

if (parentPort === null) throw new Error('Dafny worker requires a parent port.')

let [{ dotnet }, { em, Z3 }] = await Promise.all([import(new URL('_framework/dotnet.js', workerData).href), init()])
let 求解器表 = 创建求解器表(em, Z3)
let 运行时 = await dotnet.create()
运行时.setModuleImports('dafnyZ3', { evaluate: 求解器表.evaluate, close: 求解器表.close })

let { mainAssemblyName } = 运行时.getConfig()
await 运行时.runMain(mainAssemblyName, [])
let { DafnyBrowser } = await 运行时.getAssemblyExports(mainAssemblyName)

parentPort.on('message', async ({ id, operation, source, ...参数 }) => {
  try {
    let 接口 = DafnyBrowser.BrowserApi
    let { project = null, sections } = 参数
    let 结果
    if (operation === 'compile') 结果 = await 接口.CompileToJs(source, project)
    else if (operation === 'symbols') 结果 = await 接口.Symbols(source, project, sections)
    else if (operation === 'completions') {
      结果 = await 接口.Completions(source, project, 参数.line, 参数.column, sections)
    } else {
      结果 = await 接口.Verify(source, project, 参数.timeLimitSeconds, 参数.counterexamples, false, false)
    }
    parentPort.postMessage({ id, ok: true, result: JSON.parse(结果) })
  } catch (错误) {
    parentPort.postMessage({ id, ok: false, error: String(错误) })
  } finally {
    求解器表.closeAll()
  }
})
parentPort.postMessage({ type: 'ready' })
