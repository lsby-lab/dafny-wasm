// 语言服务器核心：把 LSP 请求翻译成验证器的调用。不依赖运行环境，Node 与浏览器入口共用。
//
// LSP 的行列从 0 开始，验证器的行列从 1 开始；列都按 UTF-16 计。
import { TextDocument } from 'vscode-languageserver-textdocument'
import { 文件表, 引入列表, 引入名称 } from './files.js'
import { 标记类型, 语义标记 } from './tokens.js'
import { 实例组 } from './verifiers.js'

/** LSP 规定的编号。直接写出数值，核心就不必依赖 vscode-languageserver 的 Node 或浏览器入口。 */
let 严重性 = { error: 1, warning: 2, info: 4 }
let 补全种类 = {
  method: 2,
  function: 3,
  constructor: 4,
  field: 5,
  variable: 6,
  type: 7,
  module: 9,
  keyword: 14,
}
let 请求失败 = -32803
let 参数无效 = -32602

let 默认设置 = { verification: 'change', timeLimitSeconds: 0, counterexamples: false }

function 读取设置(原有, 值) {
  let { verification, timeLimitSeconds, counterexamples } = 值 ?? {}
  return {
    verification: ['change', 'save', 'off'].includes(verification) ? verification : 原有.verification,
    timeLimitSeconds:
      Number.isInteger(timeLimitSeconds) && timeLimitSeconds >= 0 ? timeLimitSeconds : 原有.timeLimitSeconds,
    counterexamples: typeof counterexamples === 'boolean' ? counterexamples : 原有.counterexamples,
  }
}

function 转范围({ line, column, endLine, endColumn }) {
  return {
    start: { line: line - 1, character: column - 1 },
    end: { line: endLine - 1, character: endColumn - 1 },
  }
}

function 包含({ start, end }, { line, character }) {
  return (
    (start.line < line || (start.line === line && start.character <= character)) &&
    (line < end.line || (line === end.line && character <= end.character))
  )
}

function 诊断范围({ line, column, end }) {
  if (line === null || line < 1) return { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }
  let 列 = Math.max(1, column ?? 1)
  return 转范围({ line, column: 列, endLine: end?.line ?? line, endColumn: end?.column ?? 列 + 1 })
}

/**
 * @param 连接 vscode-languageserver 的连接，由调用方开始监听。
 * @param 选项.createVerifier 创建 WASM 验证器；会同时使用两个。
 * @param 选项.ResponseError 连接所用入口的同名类，错误编号靠它传给客户端。
 * @param 选项.readFile 按 URI 读取编辑器没有打开的文件，不存在时返回 null。
 */
export function 启动语言服务器(
  连接,
  { createVerifier, readFile, ResponseError, files = {}, rootUri, debounceMs = 300 },
) {
  let 文件 = new 文件表(readFile)
  let 实例 = new 实例组(createVerifier)
  let 设置 = 默认设置
  let 能力 = {}

  // 每个打开的文档最近一次的检查结果。文档之间的诊断按所在文件合并后发布。
  let 检查表 = new Map()
  let 已发布 = new Set()
  let 符号缓存 = new Map()
  let 计时器表 = new Map()
  let 验证队列 = []
  // 等待验证结果的 dafny/verify 请求；验证被取消或内容又有变化时得到 null。
  let 等待验证 = new Map()
  let 正在验证 = null

  let 记录错误 = (错误) => 连接.console.error(错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误))

  /** 查询失败不应让编辑器报错，记录后按没有结果处理。 */
  function 容错(空结果, 处理) {
    return async (参数) => {
      let 名称 = 文件.名称(参数.textDocument.uri)
      if (名称 === null) return 空结果
      try {
        return await 处理(名称, 参数)
      } catch (错误) {
        记录错误(错误)
        return 空结果
      }
    }
  }

  // 符号 -------------------------------------------------------------------

  /** 内容不变时只查询一次；同时到来的请求共用同一次查询。 */
  async function 取符号(名称) {
    let 项目 = await 文件.项目(名称)
    if (项目 === null) return null
    let 键 = JSON.stringify(项目)
    let 缓存 = 符号缓存.get(名称)
    if (缓存?.键 !== 键) {
      let { source, ...其余 } = 项目
      let 结果 = 实例.查询((验证器) => 验证器.symbols(source, { recover: true, ...其余 }))
      缓存 = { 键, 项目, 结果 }
      符号缓存.set(名称, 缓存)
      结果.catch(() => {
        if (符号缓存.get(名称) === 缓存) 符号缓存.delete(名称)
      })
    }
    return { 键, 项目, ...(await 缓存.结果) }
  }

  async function 符号位于(名称, 位置) {
    let 结果 = await 取符号(名称)
    return 结果?.symbols.find((符号) => 包含(转范围(符号.range), 位置)) ?? null
  }

  // 检查 -------------------------------------------------------------------

  function 安排检查(名称, { 验证 = 设置.verification === 'change' } = {}) {
    let 之前 = 计时器表.get(名称)
    clearTimeout(之前?.计时器)
    let 需要验证 = 验证 || 之前?.需要验证 === true
    let 计时器 = setTimeout(() => {
      计时器表.delete(名称)
      检查(名称, 需要验证).catch(记录错误)
    }, debounceMs)
    计时器表.set(名称, { 计时器, 需要验证 })
  }

  function 结束等待(名称, 结果) {
    let 列表 = 等待验证.get(名称) ?? []
    等待验证.delete(名称)
    for (let { 完成 } of 列表) 完成(结果)
  }

  /** 从队列中去掉；正在验证时丢弃进行中的结果。 */
  function 取消(名称) {
    验证队列 = 验证队列.filter((项) => 项 !== 名称)
    if (正在验证 === 名称) 实例.取消验证()
    else 结束等待(名称, null)
  }

  function 排队验证(名称) {
    if (验证队列.includes(名称) === false) 验证队列.push(名称)
    if (正在验证 === null) 依次验证().catch(记录错误)
  }

  /** 文件内容变化后，重新检查它以及引入了它的已打开文档。 */
  function 内容已变(名称) {
    for (let 文档名 of 文件.文档.keys()) {
      let 相关 = 文档名 === 名称 || 名称 in (符号缓存.get(文档名)?.项目.files ?? {}) || 缺少(文档名, 名称)
      if (相关 === false) continue
      取消(文档名)
      安排检查(文档名)
    }
  }

  /** 文档引入了一个上次还不存在的文件。 */
  function 缺少(文档名, 名称) {
    let 项目 = 符号缓存.get(文档名)?.项目
    if (项目 === undefined) return false
    return Object.entries({ ...项目.files, [文档名]: 项目.source }).some(([来源, 文本]) =>
      引入列表(文本).some(({ 路径 }) => 引入名称(来源, 路径) === 名称),
    )
  }

  async function 检查(名称, 需要验证) {
    if (文件.文档.has(名称) === false) return
    let 版本 = 文件.文档.get(名称).version
    通知状态(名称, 'resolving')
    let 结果
    try {
      结果 = await 取符号(名称)
    } catch (错误) {
      通知状态(名称, 'failed')
      throw 错误
    }
    if (结果 === null || 文件.文档.get(名称)?.version !== 版本) return

    let 之前 = 检查表.get(名称)
    if (之前?.键 !== 结果.键) {
      检查表.set(名称, { 键: 结果.键, diagnostics: 结果.diagnostics, declarations: null })
      发布诊断()
      刷新视图()
    }
    let 有错误 = 结果.diagnostics.some(({ severity }) => severity === 'error')
    let 已验证 = 之前?.键 === 结果.键 && 之前.declarations !== null
    if (有错误 === true || 需要验证 === false || 已验证 === true) {
      通知状态(名称, 有错误 === true ? 'invalid' : 已验证 === true ? 'verified' : 'resolved')
      return
    }
    排队验证(名称)
  }

  async function 依次验证() {
    for (let 名称 = 验证队列.shift(); 名称 !== undefined; 名称 = 验证队列.shift()) {
      正在验证 = 名称
      try {
        结束等待(名称, await 验证(名称))
      } catch (错误) {
        通知状态(名称, 'failed')
        记录错误(错误)
        let 列表 = 等待验证.get(名称) ?? []
        等待验证.delete(名称)
        for (let { 失败 } of 列表) 失败(new ResponseError(请求失败, 错误.message))
      } finally {
        正在验证 = null
      }
    }
  }

  /** 没有得到当前内容的结果时返回 null。 */
  async function 验证(名称) {
    let 版本 = 文件.文档.get(名称)?.version
    let 项目 = await 文件.项目(名称)
    if (版本 === undefined || 项目 === null) return null
    let 键 = JSON.stringify(项目)
    let { source, ...其余 } = 项目
    通知状态(名称, 'verifying')
    let { timeLimitSeconds, counterexamples } = 设置
    let 结果 = await 实例.验证((验证器) => 验证器.verify(source, { ...其余, timeLimitSeconds, counterexamples }))
    // 被取消，或者期间又有改动：由后来的检查接手。
    if (结果 === null || 文件.文档.get(名称)?.version !== 版本) {
      if (文件.文档.has(名称) === true) 通知状态(名称, 'cancelled')
      return null
    }
    检查表.set(名称, { 键, diagnostics: 结果.diagnostics, declarations: 结果.declarations })
    发布诊断()
    刷新视图()
    通知状态(名称, 结果.stage === 'verification' ? 'verified' : 'invalid')
    return 结果
  }

  /** 自定义通知，供客户端显示进度和每个声明的验证结果。 */
  function 通知状态(名称, status) {
    let 声明 = status === 'verified' ? (检查表.get(名称)?.declarations ?? []) : []
    void 连接.sendNotification('dafny/verificationStatus', {
      uri: 文件.地址(名称),
      version: 文件.文档.get(名称)?.version ?? null,
      status,
      declarations: 声明
        .filter(({ file }) => file === undefined)
        .map(({ range, ...其余 }) => ({ ...其余, range: 转范围(range) })),
    })
  }

  function 刷新视图() {
    if (能力.workspace?.codeLens?.refreshSupport === true) {
      连接.sendRequest('workspace/codeLens/refresh').catch(记录错误)
    }
    if (能力.workspace?.semanticTokens?.refreshSupport === true) {
      连接.sendRequest('workspace/semanticTokens/refresh').catch(记录错误)
    }
  }

  function 发布诊断() {
    let 按文件 = new Map([...检查表.keys()].map((名称) => [名称, new Map()]))
    for (let [名称, { diagnostics }] of 检查表) {
      for (let 诊断 of diagnostics) {
        // 其他文件自己的提示由打开它的文档报告，这里只带上影响当前文档的错误。
        if (诊断.file !== undefined && 诊断.severity !== 'error') continue
        let 所在 = 诊断.file ?? 名称
        let 转换后 = 转换诊断(诊断, 名称)
        let 列表 = 按文件.get(所在) ?? new Map()
        按文件.set(所在, 列表)
        // 被引入文件的错误会由每个引入它的文档各报一次。
        列表.set(JSON.stringify([转换后.range, 转换后.message]), 转换后)
      }
    }
    for (let 名称 of 已发布) if (按文件.has(名称) === false) 按文件.set(名称, new Map())
    已发布.clear()
    for (let [名称, 列表] of 按文件) {
      if (列表.size > 0) 已发布.add(名称)
      void 连接.sendDiagnostics({ uri: 文件.地址(名称), diagnostics: [...列表.values()] })
    }
  }

  function 转换诊断(诊断, 名称) {
    let message = 诊断.message.replace(/^Error: /, '')
    if (诊断.condition !== undefined) message += '\nCould not prove: ' + 诊断.condition
    let 相关 = 诊断.related ?? []
    if (能力.textDocument?.publishDiagnostics?.relatedInformation !== true) {
      for (let 项 of 相关) message += `\n${项.message} (${项.file ?? 'line'} ${项.range.line})`
      相关 = []
    }
    let 反例 = 诊断.counterexample
      ?.at(-1)
      ?.assumption.replace(/^assume\s+/, '')
      .replace(/;$/, '')
    if (反例 !== undefined) message += '\nCounterexample: ' + 反例
    return {
      range: 诊断范围(诊断),
      severity: 严重性[诊断.severity] ?? 严重性.info,
      source: 'dafny',
      message,
      ...(相关.length === 0
        ? {}
        : {
            relatedInformation: 相关.map((项) => ({
              message: 项.message,
              location: { uri: 文件.地址(项.file ?? 名称), range: 转范围(项.range) },
            })),
          }),
    }
  }

  // 生命周期 ---------------------------------------------------------------

  连接.onInitialize((参数) => {
    能力 = 参数.capabilities
    设置 = 读取设置(设置, 参数.initializationOptions)
    let 根 = 参数.workspaceFolders?.[0]?.uri ?? 参数.rootUri ?? rootUri
    for (let [路径, 文本] of Object.entries(files)) {
      if (typeof 根 !== 'string') throw new Error('The files of the language server need a root URI.')
      let 名称 = 文件.名称(根.replace(/\/*$/, '/') + 路径.split('/').map(encodeURIComponent).join('/'))
      if (名称 !== null) 文件.附加(名称, 文本)
    }
    let 文件筛选 = { filters: [{ pattern: { glob: '**/*.dfy' } }] }
    return {
      capabilities: {
        textDocumentSync: { openClose: true, change: 2, save: true },
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentHighlightProvider: true,
        completionProvider: { triggerCharacters: ['.'] },
        semanticTokensProvider: { legend: { tokenTypes: 标记类型, tokenModifiers: [] }, full: true },
        codeActionProvider: { codeActionKinds: ['quickfix'] },
        codeLensProvider: {},
        workspace: { fileOperations: { didDelete: 文件筛选 } },
      },
      serverInfo: { name: 'dafny-wasm' },
    }
  })

  连接.onInitialized(() => {
    // 编辑器没有打开的文件可能在别处被修改。
    if (能力.workspace?.didChangeWatchedFiles?.dynamicRegistration !== true) return
    连接.sendRequest('client/registerCapability', {
      registrations: [
        {
          id: 'dafny-files',
          method: 'workspace/didChangeWatchedFiles',
          registerOptions: { watchers: [{ globPattern: '**/*.dfy' }] },
        },
      ],
    }).catch(记录错误)
  })

  连接.onDidOpenTextDocument(({ textDocument: { uri, languageId, version, text } }) => {
    let 名称 = 文件.名称(uri)
    if (名称 === null) return
    文件.打开(名称, uri, TextDocument.create(uri, languageId, version, text))
    内容已变(名称)
  })

  连接.onDidChangeTextDocument(({ textDocument: { uri, version }, contentChanges }) => {
    let 名称 = 文件.名称(uri)
    let 文档 = 名称 === null ? undefined : 文件.文档.get(名称)
    if (文档 === undefined) return
    文件.打开(名称, uri, TextDocument.update(文档, contentChanges, version))
    内容已变(名称)
  })

  连接.onDidSaveTextDocument(({ textDocument: { uri } }) => {
    let 名称 = 文件.名称(uri)
    if (名称 !== null && 设置.verification !== 'off') 安排检查(名称, { 验证: true })
  })

  function 移除(名称) {
    clearTimeout(计时器表.get(名称)?.计时器)
    计时器表.delete(名称)
    取消(名称)
    符号缓存.delete(名称)
    检查表.delete(名称)
    发布诊断()
  }

  连接.onDidCloseTextDocument(({ textDocument: { uri } }) => {
    let 名称 = 文件.名称(uri)
    if (名称 === null) return
    文件.文档.delete(名称)
    移除(名称)
    // 没有保存的内容不再有效。
    内容已变(名称)
  })

  连接.workspace.onDidDeleteFiles(({ files: 列表 }) => {
    for (let { uri } of 列表) {
      let 名称 = 文件.名称(uri)
      if (名称 === null) continue
      文件.删除(名称)
      移除(名称)
      内容已变(名称)
    }
  })

  连接.onDidChangeWatchedFiles(({ changes }) => {
    for (let { uri } of changes) {
      let 名称 = 文件.名称(uri)
      if (名称 !== null && 文件.文档.has(名称) === false) 内容已变(名称)
    }
  })

  连接.onDidChangeConfiguration(({ settings }) => {
    let 新设置 = 读取设置(设置, settings?.dafny)
    if (JSON.stringify(新设置) === JSON.stringify(设置)) return
    设置 = 新设置
    检查表.clear()
    for (let 名称 of 文件.文档.keys()) {
      取消(名称)
      安排检查(名称)
    }
  })

  连接.onShutdown(() => {
    for (let { 计时器 } of 计时器表.values()) clearTimeout(计时器)
    for (let 名称 of [...等待验证.keys(), ...验证队列]) 取消(名称)
    实例.释放()
  })

  // 查询 -------------------------------------------------------------------

  连接.onHover(
    容错(null, async (名称, { position }) => {
      let 符号 = await 符号位于(名称, position)
      if (符号 === null || 符号.description === null) return null
      return {
        contents: { kind: 'markdown', value: '```dafny\n' + 符号.description + '\n```' },
        range: 转范围(符号.range),
      }
    }),
  )

  连接.onDefinition(
    容错([], async (名称, { position }) => {
      let 引入 = 引入列表((await 文件.文本(名称)) ?? '').find(
        ({ 行, 起, 止 }) => 行 === position.line && 起 <= position.character && position.character <= 止,
      )
      if (引入 !== undefined) {
        let 目标 = 引入名称(名称, 引入.路径)
        if (目标 === null || (await 文件.文本(目标)) === null) return []
        let 开头 = { line: 0, character: 0 }
        return [{ uri: 文件.地址(目标), range: { start: 开头, end: 开头 } }]
      }
      let 定义 = (await 符号位于(名称, position))?.definition ?? null
      return 定义 === null ? [] : [{ uri: 文件.地址(定义.file ?? 名称), range: 转范围(定义) }]
    }),
  )

  /** 某个文档中与给定定义相同的全部符号。 */
  async function 同一符号(文档名, 定义, 定义文件) {
    let 键 = (范围, 所在) => [所在, 范围.line, 范围.column].join(':')
    let 目标 = 键(定义, 定义文件)
    return ((await 取符号(文档名))?.symbols ?? []).filter(
      ({ definition }) => definition !== null && 键(definition, definition.file ?? 文档名) === 目标,
    )
  }

  连接.onDocumentHighlight(
    容错([], async (名称, { position }) => {
      let 定义 = (await 符号位于(名称, position))?.definition ?? null
      if (定义 === null) return []
      return (await 同一符号(名称, 定义, 定义.file ?? 名称)).map(({ range }) => ({ range: 转范围(range) }))
    }),
  )

  // 在定义所在的文件、已打开的文档以及它们引入的文件里查找。
  连接.onReferences(
    容错([], async (名称, { position, context }) => {
      let 定义 = (await 符号位于(名称, position))?.definition ?? null
      if (定义 === null) return []
      let 定义文件 = 定义.file ?? 名称
      let 范围 = new Set([定义文件, ...文件.文档.keys()])
      for (let 文档名 of 文件.文档.keys()) {
        for (let 引入 of Object.keys((await 文件.项目(文档名))?.files ?? {})) 范围.add(引入)
      }
      let 结果 = []
      for (let 文档名 of 范围) {
        for (let { range, isDefinition } of await 同一符号(文档名, 定义, 定义文件)) {
          if (isDefinition === true && context.includeDeclaration === false) continue
          结果.push({ uri: 文件.地址(文档名), range: 转范围(range) })
        }
      }
      return 结果
    }),
  )

  连接.onCompletion(
    容错([], async (名称, { position }) => {
      let 项目 = await 文件.项目(名称)
      if (项目 === null) return []
      let { source, ...其余 } = 项目
      let 行文本 = source.split('\n')[position.line]
      if (行文本 === undefined) return []
      let 列 = Math.min(position.character, 行文本.length)
      let { items } = await 实例.查询((验证器) =>
        验证器.completions(source, { line: position.line + 1, column: 列 + 1 }, 其余),
      )
      // 名称可以含有 ' 和 ?，客户端的取词规则不一定包括它们，所以明确给出要替换的范围。
      let 前缀 = /[\w'?]*$/.exec(行文本.slice(0, 列))[0]
      let range = {
        start: { line: position.line, character: 列 - 前缀.length },
        end: { line: position.line, character: position.character },
      }
      return items.map(({ name, kind, description }, 索引) => ({
        label: name,
        kind: 补全种类[kind],
        sortText: String(索引).padStart(5, '0'),
        textEdit: { range, newText: name },
        ...(description === null ? {} : { detail: description }),
      }))
    }),
  )

  连接.languages.semanticTokens.on(
    容错({ data: [] }, async (名称) => {
      let 结果 = await 取符号(名称)
      let data = []
      let 上一行 = 0
      let 上一列 = 0
      for (let { 行, 列, 长度, 类型 } of 结果 === null ? [] : 语义标记(结果.项目.source, 结果.symbols)) {
        data.push(行 - 上一行, 行 === 上一行 ? 列 - 上一列 : 列, 长度, 标记类型.indexOf(类型), 0)
        上一行 = 行
        上一列 = 列
      }
      return { data }
    }),
  )

  /** 当前内容的检查结果；内容已经变化时为 null，旧的位置不再可靠。 */
  async function 当前检查(名称) {
    let 检查结果 = 检查表.get(名称)
    if (检查结果 === undefined || 检查结果.键 !== JSON.stringify(await 文件.项目(名称))) return null
    return 检查结果
  }

  连接.onCodeAction(
    容错([], async (名称, { textDocument, range }) => {
      let 结果 = []
      for (let 诊断 of (await 当前检查(名称))?.diagnostics ?? []) {
        if (诊断.fixes === undefined || 诊断.file !== undefined) continue
        let 所在 = 诊断范围(诊断)
        if (所在.end.line < range.start.line || range.end.line < 所在.start.line) continue
        for (let { title, line, column, text } of 诊断.fixes) {
          let 位置 = { line: line - 1, character: column - 1 }
          结果.push({
            title,
            kind: 'quickfix',
            diagnostics: [转换诊断(诊断, 名称)],
            edit: { changes: { [textDocument.uri]: [{ range: { start: 位置, end: 位置 }, newText: text }] } },
          })
        }
      }
      return 结果
    }),
  )

  let 结论文字 = { verified: '✓ Verified', failed: '✗ Not proved', timeout: '✗ Timed out', inconclusive: '? Unknown' }

  连接.onCodeLens(
    容错([], async (名称) =>
      ((await 当前检查(名称))?.declarations ?? [])
        .filter(({ file }) => file === undefined)
        .map(({ range, outcome, milliseconds }) => ({
          range: 转范围(range),
          command: { title: `${结论文字[outcome]} · ${(milliseconds / 1000).toFixed(1)} s`, command: '' },
        })),
    ),
  )

  // 自定义请求 -------------------------------------------------------------

  async function 请求项目(参数) {
    let 名称 = 文件.名称(参数?.textDocument?.uri ?? '')
    let 项目 = 名称 === null ? null : await 文件.项目(名称)
    if (项目 === null) throw new ResponseError(参数无效, 'Unknown document')
    return 项目
  }

  /** 立即验证一次，不受设置影响，返回验证器的完整结果。诊断也会随之更新。 */
  连接.onRequest('dafny/verify', async (参数) => {
    let { file } = await 请求项目(参数)
    if (文件.文档.has(file) === false) throw new ResponseError(参数无效, 'The document is not open')
    return new Promise((完成, 失败) => {
      等待验证.set(file, [...(等待验证.get(file) ?? []), { 完成, 失败 }])
      排队验证(file)
    })
  })

  连接.onNotification('dafny/cancelVerification', (参数) => {
    let 名称 = 文件.名称(参数?.textDocument?.uri ?? '')
    if (名称 !== null) 取消(名称)
  })

  /** 编译成 JavaScript，由客户端决定怎么运行。不验证。 */
  连接.onRequest('dafny/compile', async (参数) => {
    let { source, ...其余 } = await 请求项目(参数)
    let 结果 = await 实例
      .查询((验证器) => 验证器.compileToJs(source, 其余))
      .catch((错误) => {
        throw new ResponseError(请求失败, 错误.message)
      })
    if (结果.ok === false) {
      let 错误列表 = 结果.diagnostics.filter(({ severity }) => severity === 'error')
      throw new ResponseError(请求失败, 错误列表.map(({ message, line }) => `line ${line}: ${message}`).join('\n'))
    }
    return { javascript: 结果.js, callToMain: 结果.callToMain, hasMain: 结果.hasMain }
  })
}
