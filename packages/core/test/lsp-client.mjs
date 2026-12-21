import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createProtocolConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-languageserver/node'

/** 启动真正的语言服务器进程，并保存它发来的诊断和验证状态。 */
export async function 启动客户端(rootUri, { capabilities = {}, initializationOptions } = {}) {
  let 入口 = fileURLToPath(new URL('../bin/dafny-wasm-lsp.js', import.meta.url))
  let 进程 = spawn(process.execPath, [入口, '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] })
  let 已退出 = new Promise((完成) => 进程.once('exit', 完成))
  let 连接 = createProtocolConnection(new StreamMessageReader(进程.stdout), new StreamMessageWriter(进程.stdin))
  let 诊断表 = new Map()
  let 状态列表 = []
  let 日志 = []
  let 等待者 = new Set()

  function 通知() {
    for (let 检查 of 等待者) 检查()
  }
  连接.onNotification('textDocument/publishDiagnostics', ({ uri, diagnostics }) => {
    诊断表.set(uri, diagnostics)
    通知()
  })
  连接.onNotification('dafny/verificationStatus', (状态) => {
    状态列表.push(状态)
    通知()
  })
  连接.onNotification('window/logMessage', ({ message }) => 日志.push(message))
  连接.listen()
  let 初始化 = 连接.sendRequest('initialize', {
    processId: process.pid,
    rootUri,
    capabilities,
    initializationOptions,
  })
  // 服务器没能启动时请求不会得到应答，需要直接报告退出。
  let 能力 = await Promise.race([
    初始化,
    已退出.then((退出码) => {
      throw new Error('The language server exited during startup with code ' + 退出码)
    }),
  ])
  await 连接.sendNotification('initialized', {})

  let 版本 = 0
  return {
    capabilities: 能力.capabilities,
    诊断表,
    状态列表,
    日志,
    请求: (方法, uri, 其余 = {}) => 连接.sendRequest(方法, { textDocument: { uri }, ...其余 }),
    通知服务器: (方法, 参数) => 连接.sendNotification(方法, 参数),
    打开: (uri, text) =>
      连接.sendNotification('textDocument/didOpen', {
        textDocument: { uri, languageId: 'dafny', version: ++版本, text },
      }),
    修改: (uri, contentChanges) =>
      连接.sendNotification('textDocument/didChange', { textDocument: { uri, version: ++版本 }, contentChanges }),
    /** 等到最近一次修改的检查以给定状态结束。 */
    等待状态(uri, status) {
      let 期望版本 = 版本
      return new Promise((完成, 失败) => {
        let 计时器 = setTimeout(() => {
          等待者.delete(检查)
          失败(new Error(`Timed out waiting for ${status}: ${JSON.stringify([状态列表.slice(-5), 日志])}`))
        }, 60000)
        function 检查() {
          let 状态 = 状态列表.findLast((项) => 项.uri === uri && 项.status === status && 项.version >= 期望版本)
          if (状态 === undefined) return
          clearTimeout(计时器)
          等待者.delete(检查)
          完成(状态)
        }
        等待者.add(检查)
        检查()
      })
    },
    async 关闭() {
      await 连接.sendRequest('shutdown')
      await 连接.sendNotification('exit')
      assert.equal(await 已退出, 0)
      连接.dispose()
    },
  }
}

/** 片段第一次出现的位置，可以再向后移动几列。 */
export function 位置(源码, 片段, 偏移 = 0) {
  let 索引 = 源码.indexOf(片段)
  assert.ok(索引 >= 0, '找不到片段: ' + 片段)
  let 前文 = 源码.slice(0, 索引 + 偏移)
  return { line: 前文.split('\n').length - 1, character: 前文.length - (前文.lastIndexOf('\n') + 1) }
}
