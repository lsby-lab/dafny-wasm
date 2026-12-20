import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { 创建会话 } from './verification-session.js'

let 执行文件 = promisify(execFile)

export async function 查找Dafny(指定路径) {
  if (指定路径 !== undefined) {
    let 路径 = resolve(指定路径)
    if ((await stat(路径)).isFile() === false) throw new Error('dafnyPath is not a file: ' + 路径)
    await access(路径, constants.X_OK)
    return 路径
  }

  let 文件名 = process.platform === 'win32' ? 'dafny.exe' : 'dafny'
  for (let 目录 of (process.env.PATH ?? '').split(delimiter)) {
    let 路径目录 = 目录.replace(/^"(.*)"$/, '$1')
    if (isAbsolute(路径目录) === false) continue
    let 路径 = join(路径目录, 文件名)
    let 文件 = await stat(路径).catch((错误) => {
      if (错误.code === 'ENOENT' || 错误.code === 'ENOTDIR') return null
      throw 错误
    })
    if (文件 === null || 文件.isFile() === false) continue
    await access(路径, constants.X_OK)
    return 路径
  }
  return null
}

function 读取结果(输出, 退出码) {
  let 诊断 = []
  let 状态 = []
  let 严重性名称 = { 1: 'error', 2: 'warning', 3: 'info', 4: 'info' }
  for (let 行 of 输出.split(/\r?\n/u)) {
    if (行.trim() === '') continue
    let { type, value } = JSON.parse(行)
    if (type === 'status') {
      状态.push(value)
    }
    if (type === 'diagnostic') {
      let 位置 = value.location?.range?.start
      诊断.push({
        severity: 严重性名称[value.severity] ?? 'info',
        source: value.source?.toLowerCase() ?? 'dafny',
        message: value.defaultFormatMessage,
        line: 位置?.line ?? null,
        column: 位置 === undefined ? null : 位置.character + 1,
      })
    }
  }

  let 错误数 = 诊断.filter(({ severity }) => severity === 'error').length
  let 摘要 = 状态.map((消息) => /Dafny program verifier finished with (\d+) verified, (\d+) errors?/u.exec(消息)).find(Boolean)
  if (摘要 !== undefined) {
    return {
      verified: 退出码 === 0 && 错误数 === 0 && Number(摘要[2]) === 0,
      verifiedCount: Number(摘要[1]),
      errorCount: Math.max(错误数, Number(摘要[2])),
      diagnostics: 诊断,
      stage: 'verification',
      smtExchangeCount: null,
    }
  }

  if (退出码 === 2 && 错误数 > 0) {
    return {
      verified: false,
      verifiedCount: 0,
      errorCount: 错误数,
      diagnostics: 诊断,
      stage: 诊断.some(({ source }) => source === 'parser') ? 'parse' : 'resolution',
      smtExchangeCount: null,
    }
  }

  throw new Error('Dafny did not report a verification result (exit ' + 退出码 + ').\n' + 输出.trim())
}

export function 创建原生会话(可执行文件) {
  let 取消 = new AbortController()

  return 创建会话(async (源码, { timeLimitSeconds, counterexamples }) => {
    let 目录 = await mkdtemp(join(tmpdir(), 'dafny-wasm-'))
    try {
      await writeFile(join(目录, 'input.dfy'), 源码, { encoding: 'utf8', signal: 取消.signal })
      let 参数 = ['verify', '--json-output', '--allow-warnings', 'input.dfy']
      if (timeLimitSeconds > 0) 参数.push('--verification-time-limit', String(timeLimitSeconds))
      if (counterexamples === true) 参数.push('--extract-counterexample')

      let 配置 = { cwd: 目录, signal: 取消.signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }
      let 输出
      let 退出码 = 0
      try {
        let 结果 = await 执行文件(可执行文件, 参数, 配置)
        输出 = 结果.stdout
      } catch (错误) {
        if (错误.code !== 2 && 错误.code !== 4) throw 错误
        退出码 = 错误.code
        输出 = 错误.stdout
      }
      return 读取结果(输出, 退出码)
    } finally {
      await rm(目录, { recursive: true })
    }
  }, () => 取消.abort())
}
