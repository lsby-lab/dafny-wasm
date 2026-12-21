import './style.css'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import type { ProgressDetail, VerifyResult } from '@lsby/dafny-wasm/browser'
import type { CompileResult } from '@lsby/dafny-wasm/lsp/browser'
import { registerDafnyLanguage } from './dafny-language'
import { runCompiledDafnyJs } from './dafny-runner'
import { DAFNY_EXAMPLES, type DafnyExample } from './examples'
import { startLanguageClient, type LanguageClient } from './language-client'
import { MAIN_FILE, Project, ROOT_URI } from './project'

self.MonacoEnvironment = {
  getWorker() {
    return new EditorWorker()
  },
}

registerDafnyLanguage()

const STORAGE_EXAMPLE_KEY = 'dafny-wasm-playground:example'

type TabId = 'diagnostics' | 'output' | 'js'

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('Missing #app element')

app.innerHTML = `
  <div class="layout">
    <header class="toolbar">
      <div class="toolbar-group">
        <div class="brand">
          <span>Dafny WASM Playground</span>
          <span class="brand-badge">Browser .NET + Z3</span>
        </div>
        <select id="example-select" aria-label="选择示例"></select>
        <button id="reset-btn" type="button" title="恢复当前示例原始代码">重置示例</button>
      </div>
      <div class="toolbar-group">
        <label class="toggle" title="编辑停止后自动验证">
          <input id="auto-verify" type="checkbox" />
          <span>自动验证</span>
        </label>
        <label class="toggle" title="失败时请求 Z3 反例模型">
          <input id="counterexamples" type="checkbox" checked />
          <span>反例</span>
        </label>
        <label class="toggle" title="每条验证义务超时（秒），0 表示默认">
          <span>超时(s)</span>
          <input id="time-limit" class="limit-input" type="number" min="0" max="600" value="15" />
        </label>
        <button id="verify-btn" class="primary" type="button" title="Ctrl+Enter">验证</button>
        <button id="run-btn" type="button" title="先验证并编译为 JS 后运行 Main()">编译运行</button>
        <button id="cancel-btn" class="danger" type="button" disabled>取消</button>
      </div>
    </header>

    <div class="status-bar">
      <span id="status-pill" class="status-pill loading">正在加载运行时…</span>
      <div id="progress-track" class="progress-track">
        <div id="progress-fill" class="progress-fill"></div>
      </div>
      <span id="status-meta" class="status-meta">准备中</span>
    </div>

    <main class="main-split">
      <section class="editor-pane">
        <div id="file-tabs" class="file-tabs"></div>
        <div id="editor"></div>
      </section>
      <section class="side-pane">
        <div class="tabs">
          <button class="tab-btn active" data-tab="diagnostics" type="button">诊断与反例</button>
          <button class="tab-btn" data-tab="output" type="button">运行输出</button>
          <button class="tab-btn" data-tab="js" type="button">生成的 JS</button>
        </div>
        <div id="panel-diagnostics" class="tab-content"></div>
        <div id="panel-output" class="tab-content" hidden></div>
        <div id="panel-js" class="tab-content" hidden></div>
      </section>
    </main>
  </div>
`

const exampleSelect = document.querySelector<HTMLSelectElement>('#example-select')!
const resetBtn = document.querySelector<HTMLButtonElement>('#reset-btn')!
const autoVerifyInput = document.querySelector<HTMLInputElement>('#auto-verify')!
const counterexamplesInput = document.querySelector<HTMLInputElement>('#counterexamples')!
const timeLimitInput = document.querySelector<HTMLInputElement>('#time-limit')!
const verifyBtn = document.querySelector<HTMLButtonElement>('#verify-btn')!
const runBtn = document.querySelector<HTMLButtonElement>('#run-btn')!
const cancelBtn = document.querySelector<HTMLButtonElement>('#cancel-btn')!
const statusPill = document.querySelector<HTMLSpanElement>('#status-pill')!
const progressTrack = document.querySelector<HTMLDivElement>('#progress-track')!
const progressFill = document.querySelector<HTMLDivElement>('#progress-fill')!
const statusMeta = document.querySelector<HTMLSpanElement>('#status-meta')!
const fileTabs = document.querySelector<HTMLDivElement>('#file-tabs')!
const editorContainer = document.querySelector<HTMLDivElement>('#editor')!
const panelDiagnostics = document.querySelector<HTMLDivElement>('#panel-diagnostics')!
const panelOutput = document.querySelector<HTMLDivElement>('#panel-output')!
const panelJs = document.querySelector<HTMLDivElement>('#panel-js')!
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'))

for (const ex of DAFNY_EXAMPLES) {
  const opt = document.createElement('option')
  opt.value = ex.id
  opt.textContent = ex.title
  exampleSelect.appendChild(opt)
}

const savedExampleId = localStorage.getItem(STORAGE_EXAMPLE_KEY)
const initialExample = DAFNY_EXAMPLES.find((e) => e.id === savedExampleId) ?? DAFNY_EXAMPLES[0]
exampleSelect.value = initialExample.id

let client: LanguageClient | null = null
let runtimeReady = false
let busy = false
let taskSeq = 0
let autoTimer: number | null = null
let verifyingModel: monaco.editor.ITextModel | null = null

const editor = monaco.editor.create(editorContainer, {
  model: null,
  theme: 'dafny-dark',
  automaticLayout: true,
  minimap: { enabled: false },
  fontSize: 13.5,
  tabSize: 2,
  scrollBeyondLastLine: false,
  renderValidationDecorations: 'on',
  'semanticHighlighting.enabled': true,
  // 悬停与补全的浮层不被编辑器边缘截断。
  fixedOverflowWidgets: true,
})

const project = new Project(fileTabs, {
  opened: (model) => client?.open(model),
  closed: (model) => client?.close(model),
  activated: (model) => editor.setModel(model),
  changed: scheduleAutoVerify,
})

// 跳转到其他文件时切换标签页。
monaco.editor.registerEditorOpener({
  openCodeEditor(_source, resource, selection) {
    const name = project.nameOf(resource)
    if (name === null) return false
    project.activate(name)
    if (selection) {
      const range = 'startLineNumber' in selection ? selection : monaco.Range.fromPositions(selection)
      editor.setSelection(range)
      editor.revealRangeInCenter(range)
    }
    editor.focus()
    return true
  },
})

function setStatus(kind: 'loading' | 'ok' | 'error' | 'idle', text: string, meta = ''): void {
  statusPill.className = `status-pill ${kind === 'idle' ? '' : kind}`.trim()
  statusPill.textContent = text
  if (meta) statusMeta.textContent = meta
}

function setBusy(nextBusy: boolean): void {
  busy = nextBusy
  verifyBtn.disabled = !runtimeReady || busy
  runBtn.disabled = !runtimeReady || busy
  cancelBtn.disabled = !runtimeReady || !busy
}

function switchTab(tab: TabId): void {
  for (const btn of tabButtons) {
    btn.classList.toggle('active', btn.dataset.tab === tab)
  }
  panelDiagnostics.hidden = tab !== 'diagnostics'
  panelOutput.hidden = tab !== 'output'
  panelJs.hidden = tab !== 'js'
}

for (const btn of tabButtons) {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab as TabId | undefined
    if (tab) switchTab(tab)
  })
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** 定位到某个文件中的一处。 */
function reveal(name: string, line: number | null, column: number | null): void {
  project.activate(name)
  const position = { lineNumber: Math.max(1, line ?? 1), column: Math.max(1, column ?? 1) }
  editor.revealPositionInCenter(position)
  editor.setPosition(position)
  editor.focus()
}

function renderDiagnostics(result: VerifyResult, verifiedFile: string, durationMs: number): void {
  const summaryClass = result.verified ? 'ok' : 'error'
  const summaryTitle = result.verified
    ? `验证通过（${result.verifiedCount} 个验证目标）`
    : `验证未通过（${result.errorCount} 个错误，阶段：${result.stage}）`

  const cardsHtml = result.diagnostics
    .map((d, index) => {
      const loc =
        d.line !== null
          ? `${d.file ? d.file + ' ' : ''}第 ${d.line} 行${d.column !== null ? ` 第 ${d.column} 列` : ''}`
          : '全局'
      const ceHtml =
        d.counterexample && d.counterexample.length > 0
          ? `
        <div class="counterexample">
          <div class="counterexample-title">反例状态 (${d.counterexample.length})</div>
          ${d.counterexample
            .map(
              (state) => `
            <div class="ce-state">${escapeHtml(state.name)} @ L${state.line}:${state.column}${state.isInitial ? ' [初始]' : ''}\n${escapeHtml(state.assumption)}</div>
          `,
            )
            .join('')}
        </div>
      `
          : ''

      const conditionHtml = d.condition
        ? `<div class="diag-related">无法证明：<code>${escapeHtml(d.condition)}</code></div>`
        : ''
      const relatedHtml = (d.related ?? [])
        .map(
          (item) => `
      <div class="diag-related">${escapeHtml(item.message)}：${escapeHtml(item.file ?? verifiedFile)} 第 ${item.range.line} 行</div>
    `,
        )
        .join('')

      return `
      <div class="diag-item ${escapeHtml(d.severity)}" data-diag-index="${index}">
        <div class="diag-header">
          <span>${escapeHtml(d.severity.toUpperCase())} · ${escapeHtml(d.source)}</span>
          <span>${escapeHtml(loc)}</span>
        </div>
        <div class="diag-message">${escapeHtml(d.message)}</div>
        ${conditionHtml}
        ${relatedHtml}
        ${ceHtml}
      </div>
    `
    })
    .join('')

  panelDiagnostics.innerHTML = `
    <div class="summary-card ${summaryClass}">
      <strong>${escapeHtml(summaryTitle)}</strong>
      <span style="color: var(--text-muted); font-size: 12px;">耗时 ${durationMs} ms · SMT 交互 ${result.smtExchangeCount} 次</span>
    </div>
    ${
      result.diagnostics.length > 0
        ? `<div class="diag-list">${cardsHtml}</div>`
        : '<div class="empty-state">没有诊断信息，所有验证义务均已满足。</div>'
    }
  `

  for (const el of panelDiagnostics.querySelectorAll<HTMLElement>('.diag-item')) {
    el.addEventListener('click', () => {
      const idx = Number(el.dataset.diagIndex)
      const diag = result.diagnostics[idx]
      if (diag) reveal(diag.file === undefined ? verifiedFile : fileName(diag.file), diag.line, diag.column)
    })
  }
}

/** 语言服务器里的文件名带有根目录。 */
function fileName(path: string): string {
  return path.slice(new URL(ROOT_URI).pathname.length - 1)
}

function renderRunOutput(compileResult: CompileResult, durationMs: number): boolean {
  panelJs.innerHTML = `<pre class="code-output">${escapeHtml(compileResult.javascript + '\n' + compileResult.callToMain)}</pre>`

  if (!compileResult.hasMain) {
    panelOutput.innerHTML = `
      <div class="summary-card ok">
        <strong>编译成功（无 Main() 入口）</strong>
        <span style="color: var(--text-muted); font-size: 12px;">编译耗时 ${durationMs} ms · 可在「生成的 JS」标签页查看翻译结果</span>
      </div>
      <div class="empty-state">当前 Dafny 程序没有定义 <code>method Main()</code>，因此仅完成 JS 编译。</div>
    `
    return true
  }

  const exec = runCompiledDafnyJs(compileResult.javascript, compileResult.callToMain)
  panelOutput.innerHTML = `
    <div class="summary-card ${exec.ok ? 'ok' : 'error'}">
      <strong>${exec.ok ? '运行完成' : '运行时异常'}</strong>
      <span style="color: var(--text-muted); font-size: 12px;">编译 ${durationMs} ms · 执行 ${exec.durationMs} ms</span>
    </div>
    <pre class="code-output">${escapeHtml(exec.output || '(无标准输出)')}${exec.error ? `\n\n[Error] ${escapeHtml(exec.error)}` : ''}</pre>
  `
  return exec.ok
}

async function runVerify(): Promise<VerifyResult | null> {
  if (!client || !runtimeReady || busy) return null
  const token = ++taskSeq
  setBusy(true)
  setStatus('loading', '正在验证…', '运行 Dafny + Z3')
  const start = performance.now()
  const model = project.active
  const name = project.nameOf(model.uri) ?? MAIN_FILE
  verifyingModel = model

  try {
    const result = await client.verify(model)
    if (token !== taskSeq) return null
    if (result === null) {
      setStatus('idle', '已取消', '可以继续编辑或重新验证')
      return null
    }
    progressTrack.hidden = true
    const duration = Math.round(performance.now() - start)
    renderDiagnostics(result, name, duration)
    setStatus(
      result.verified ? 'ok' : 'error',
      result.verified ? '验证通过' : '验证失败',
      `${result.verifiedCount} verified · ${result.errorCount} errors · ${duration} ms`,
    )
    return result
  } catch (err) {
    if (token !== taskSeq) return null
    const message = err instanceof Error ? err.message : String(err)
    setStatus('error', '验证出错', message)
    panelDiagnostics.innerHTML = `<pre class="code-output">${escapeHtml(message)}</pre>`
    return null
  } finally {
    if (token === taskSeq) setBusy(false)
  }
}

async function runCompileAndExecute(): Promise<void> {
  if (!client || !runtimeReady || busy) return
  const verified = await runVerify()
  if (!verified) return
  if (!verified.verified) {
    switchTab('diagnostics')
    return
  }

  const token = ++taskSeq
  setBusy(true)
  setStatus('loading', '正在编译 JS…', '翻译 Dafny 为 JavaScript')
  const start = performance.now()
  try {
    const compileResult = await client.compile(project.active)
    if (token !== taskSeq) return
    const duration = Math.round(performance.now() - start)
    const runOk = renderRunOutput(compileResult, duration)
    switchTab('output')
    setStatus(runOk ? 'ok' : 'error', runOk ? '编译运行完成' : '运行时异常', `${duration} ms`)
  } catch (err) {
    if (token !== taskSeq) return
    const message = err instanceof Error ? err.message : String(err)
    setStatus('error', '编译出错', message)
    panelOutput.innerHTML = `<pre class="code-output">${escapeHtml(message)}</pre>`
    switchTab('output')
  } finally {
    if (token === taskSeq) setBusy(false)
  }
}

verifyBtn.addEventListener('click', () => {
  switchTab('diagnostics')
  void runVerify()
})

runBtn.addEventListener('click', () => {
  void runCompileAndExecute()
})

cancelBtn.addEventListener('click', () => {
  if (busy && verifyingModel) client?.cancelVerification(verifyingModel)
})

exampleSelect.addEventListener('change', () => {
  const selected = DAFNY_EXAMPLES.find((e) => e.id === exampleSelect.value)
  if (!selected) return
  localStorage.setItem(STORAGE_EXAMPLE_KEY, selected.id)
  loadExample(selected)
})

resetBtn.addEventListener('click', () => {
  const selected = DAFNY_EXAMPLES.find((e) => e.id === exampleSelect.value) ?? DAFNY_EXAMPLES[0]
  loadExample(selected)
})

function loadExample({ code, files }: DafnyExample): void {
  if (busy && verifyingModel) client?.cancelVerification(verifyingModel)
  project.replace({ [MAIN_FILE]: code, ...files })
  if (runtimeReady) void runVerifyWhenIdle()
}

/** 等被取消的验证结束，再验证新的内容。 */
async function runVerifyWhenIdle(): Promise<void> {
  while (busy) await new Promise((resolve) => window.setTimeout(resolve, 20))
  await runVerify()
}

function scheduleAutoVerify(): void {
  if (!autoVerifyInput.checked || !runtimeReady) return
  if (autoTimer !== null) window.clearTimeout(autoTimer)
  autoTimer = window.setTimeout(() => {
    autoTimer = null
    if (!busy) void runVerify()
  }, 700)
}

function applySettings(): void {
  client?.configure({
    timeLimitSeconds: Math.max(0, Math.min(600, Math.trunc(Number(timeLimitInput.value)) || 0)),
    counterexamples: counterexamplesInput.checked,
  })
}
timeLimitInput.addEventListener('change', applySettings)
counterexamplesInput.addEventListener('change', applySettings)

editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
  switchTab('diagnostics')
  void runVerify()
})

editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => {
  void runCompileAndExecute()
})

function showProgress(detail: ProgressDetail): void {
  if (progressTrack.hidden) return
  const pct = detail.totalBytes > 0 ? Math.min(100, Math.round((detail.loadedBytes / detail.totalBytes) * 100)) : 0
  const loadedMb = (detail.loadedBytes / (1024 * 1024)).toFixed(1)
  const totalMb = (detail.totalBytes / (1024 * 1024)).toFixed(1)
  progressFill.style.width = `${pct}%`
  setStatus('loading', detail.stage, `${loadedMb} / ${totalMb} MB (${pct}%)`)
}

async function boot(): Promise<void> {
  panelDiagnostics.innerHTML =
    '<div class="empty-state">正在初始化 Dafny .NET WASM 与 Z3 求解器，首次加载约 66 MB，请稍候…</div>'
  panelOutput.innerHTML =
    '<div class="empty-state">点击顶部「编译运行」按钮，将验证通过的 Dafny 程序编译为 JavaScript 并执行。</div>'
  panelJs.innerHTML = '<div class="empty-state">运行「编译运行」后，可在此查看 Dafny 翻译出的 JavaScript 源码。</div>'

  const runtimeUrl = new URL('./dafny-runtime/', window.location.href).href
  try {
    client = await startLanguageClient({ runtimeUrl, rootUri: ROOT_URI, onProgress: showProgress })
    applySettings()
    project.start({ [MAIN_FILE]: initialExample.code, ...initialExample.files })
    runtimeReady = true
    await runVerify()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    setStatus('error', '初始化失败', message)
    panelDiagnostics.innerHTML = `<pre class="code-output">${escapeHtml(message)}</pre>`
  }
}

void boot()
