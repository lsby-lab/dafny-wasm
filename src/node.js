import { Worker } from 'node:worker_threads'
import { 创建原生会话, 查找Dafny } from './native.js'

function 创建工作线程(地址) {
  let 运行时 = new URL('.', 地址)
  if (运行时.protocol !== 'file:') throw new TypeError('Node requires a local file URL for runtimeUrl.')
  let 工作线程 = new Worker(new URL('./node-worker.js', import.meta.url), {
    name: 'dafny-wasm',
    workerData: 运行时.href,
    execArgv: [],
  })

  return {
    addEventListener(事件, 监听) {
      if (事件 === 'message') 工作线程.on('message', (数据) => 监听({ data: 数据 }))
      if (事件 === 'error') {
        工作线程.on('error', (错误) => 监听({ error: 错误 }))
        工作线程.on('exit', (退出码) => 监听({ error: new Error('Dafny worker exited with code ' + 退出码) }))
      }
      if (事件 === 'messageerror') 工作线程.on('messageerror', 监听)
    },
    postMessage(消息) {
      工作线程.postMessage(消息)
    },
    terminate() {
      void 工作线程.terminate().catch((错误) => 工作线程.emit('error', 错误))
    },
  }
}

export async function createVerifier(选项 = {}) {
  let { backend = 'auto', dafnyPath } = 选项
  if (backend !== 'auto' && backend !== 'native' && backend !== 'wasm') {
    throw new TypeError('Unknown Dafny backend: ' + backend)
  }
  if (backend !== 'wasm') {
    let 路径 = await 查找Dafny(dafnyPath)
    if (路径 !== null) return 创建原生会话(路径)
    if (backend === 'native') throw new Error('Dafny is not installed on PATH.')
  }
  let { 打开验证器 } = await import('./session.js')
  return 打开验证器(创建工作线程, 选项)
}
