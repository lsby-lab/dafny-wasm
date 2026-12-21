import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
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

/** 诊断所在的其他项目文件；就是源码本身或位置未知时为 null。 */
function 其他文件(位置, 目录, 入口) {
  if (typeof 位置?.uri !== 'string' || 位置.uri === 'file:///unknown') return null
  let 名称 = relative(目录, fileURLToPath(位置.uri)).replaceAll('\\', '/')
  return 名称 === 入口 || 名称.startsWith('..') || isAbsolute(名称) ? null : 名称
}

function 读取结果(输出, 退出码, 目录, 入口) {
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
      let 文件 = 其他文件(value.location, 目录, 入口)
      诊断.push({
        severity: 严重性名称[value.severity] ?? 'info',
        source: value.source?.toLowerCase() ?? 'dafny',
        message: value.defaultFormatMessage,
        line: 位置?.line ?? null,
        column: 位置 === undefined ? null : 位置.character + 1,
        ...(文件 === null ? {} : { file: 文件 }),
      })
    }
  }

  let 错误数 = 诊断.filter(({ severity }) => severity === 'error').length
  let 摘要 = 状态
    .map((消息) => /Dafny program verifier finished with (\d+) verified, (\d+) errors?/u.exec(消息))
    .find(Boolean)
  if (摘要 !== undefined) {
    return {
      verified: 退出码 === 0 && 错误数 === 0 && Number(摘要[2]) === 0,
      verifiedCount: Number(摘要[1]),
      errorCount: Math.max(错误数, Number(摘要[2])),
      diagnostics: 诊断,
      stage: 'verification',
      smtExchangeCount: null,
      declarations: [],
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
      declarations: [],
    }
  }

  throw new Error('Dafny did not report a verification result (exit ' + 退出码 + ').\n' + 输出.trim())
}

export function 创建原生会话(可执行文件) {
  let 取消 = new AbortController()

  return 创建会话(
    async (源码, { timeLimitSeconds, counterexamples, project }) => {
      let 目录 = await realpath(await mkdtemp(join(tmpdir(), 'dafny-wasm-')))
      try {
        let { file: 入口 = 'input.dfy', files = {} } = project === null ? {} : JSON.parse(project)
        for (let [名称, 文本] of Object.entries({ ...files, [入口]: 源码 })) {
          let 路径 = join(目录, 名称)
          await mkdir(dirname(路径), { recursive: true })
          await writeFile(路径, 文本, { encoding: 'utf8', signal: 取消.signal })
        }
        let 参数 = ['verify', '--json-output', '--allow-warnings', 入口]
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
        return 读取结果(输出, 退出码, 目录, 入口)
      } finally {
        await rm(目录, { recursive: true })
      }
    },
    () => 取消.abort(),
  )
}
