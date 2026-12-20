import './style.css'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import { createVerifier, type CompileToJsResult, type Diagnostic, type Verifier, type VerifyResult } from '@lsby/dafny-wasm/browser'
import { DAFNY_LANGUAGE_ID, registerDafnyLanguage } from './dafny-language'
import { runCompiledDafnyJs } from './dafny-runner'
import { DAFNY_EXAMPLES } from './examples'

self.MonacoEnvironment = {
  getWorker() {
    return new EditorWorker()
  },
}

registerDafnyLanguage()

const STORAGE_CODE_KEY = 'dafny-wasm-playground:code'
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
const initialCode = localStorage.getItem(STORAGE_CODE_KEY) ?? initialExample.code

const model = monaco.editor.createModel(initialCode, DAFNY_LANGUAGE_ID)
const editor = monaco.editor.create(editorContainer, {
  model,
  theme: 'vs-dark',
  automaticLayout: true,
  minimap: { enabled: false },
  fontSize: 13.5,
  tabSize: 2,
  scrollBeyondLastLine: false,
  renderValidationDecorations: 'on',
})

let verifier: Verifier | null = null
let runtimeReady = false
let busy = false
let taskSeq = 0
let autoTimer: number | null = null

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

function toMonacoSeverity(severity: string): monaco.MarkerSeverity {
  if (severity === 'error') return monaco.MarkerSeverity.Error
  if (severity === 'warning') return monaco.MarkerSeverity.Warning
  return monaco.MarkerSeverity.Info
}

function syncEditorMarkers(diagnostics: Diagnostic[]): void {
  const markers: monaco.editor.IMarkerData[] = diagnostics.map((d) => {
    const line = Math.max(1, d.line ?? 1)
    const col = Math.max(1, d.column ?? 1)
    const lineLength = Math.max(col + 1, model.getLineMaxColumn(Math.min(line, model.getLineCount())))
    return {
      severity: toMonacoSeverity(d.severity),
      message: d.message,
      source: d.source,
      startLineNumber: line,
      startColumn: col,
      endLineNumber: line,
      endColumn: lineLength,
    }
  })
  monaco.editor.setModelMarkers(model, 'dafny', markers)
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function renderDiagnostics(result: VerifyResult, durationMs: number): void {
  syncEditorMarkers(result.diagnostics)

  const summaryClass = result.verified ? 'ok' : 'error'
  const summaryTitle = result.verified
    ? `验证通过（${result.verifiedCount} 个验证目标）`
    : `验证未通过（${result.errorCount} 个错误，阶段：${result.stage}）`

  const cardsHtml = result.diagnostics.map((d, index) => {
    const loc = d.line !== null ? `第 ${d.line} 行${d.column !== null ? ` 第 ${d.column} 列` : ''}` : '全局'
    const ceHtml = d.counterexample && d.counterexample.length > 0
      ? `
        <div class="counterexample">
          <div class="counterexample-title">反例状态 (${d.counterexample.length})</div>
          ${d.counterexample.map((state) => `
            <div class="ce-state">${escapeHtml(state.name)} @ L${state.line}:${state.column}${state.isInitial ? ' [初始]' : ''}\n${escapeHtml(state.assumption)}</div>
          `).join('')}
        </div>
      `
      : ''

    return `
      <div class="diag-item ${escapeHtml(d.severity)}" data-diag-index="${index}">
        <div class="diag-header">
          <span>${escapeHtml(d.severity.toUpperCase())} · ${escapeHtml(d.source)}</span>
          <span>${escapeHtml(loc)}</span>
        </div>
        <div class="diag-message">${escapeHtml(d.message)}</div>
        ${ceHtml}
      </div>
    `
  }).join('')

  panelDiagnostics.innerHTML = `
    <div class="summary-card ${summaryClass}">
      <strong>${escapeHtml(summaryTitle)}</strong>
      <span style="color: var(--text-muted); font-size: 12px;">耗时 ${durationMs} ms · SMT 交互 ${result.smtExchangeCount} 次</span>
    </div>
    ${result.diagnostics.length > 0
      ? `<div class="diag-list">${cardsHtml}</div>`
      : '<div class="empty-state">没有诊断信息，所有验证义务均已满足。</div>'}
  `

  for (const el of panelDiagnostics.querySelectorAll<HTMLElement>('.diag-item')) {
    el.addEventListener('click', () => {
      const idx = Number(el.dataset.diagIndex)
      const diag = result.diagnostics[idx]
      if (!diag) return
      const lineNumber = Math.max(1, diag.line ?? 1)
      const column = Math.max(1, diag.column ?? 1)
      editor.revealPositionInCenter({ lineNumber, column })
      editor.setPosition({ lineNumber, column })
      editor.focus()
    })
  }
}

function renderRunOutput(compileResult: CompileToJsResult, durationMs: number): boolean {
  if (!compileResult.ok) {
    syncEditorMarkers(compileResult.diagnostics)
    panelOutput.innerHTML = `
      <div class="summary-card error">
        <strong>编译失败（阶段：${escapeHtml(compileResult.stage)}）</strong>
        <span style="color: var(--text-muted); font-size: 12px;">${compileResult.errorCount} 个错误</span>
      </div>
      <pre class="code-output">${escapeHtml(compileResult.diagnostics.map((d) => d.message).join('\n\n') || '编译未通过')}</pre>
    `
    panelJs.innerHTML = '<div class="empty-state">编译失败，未生成 JavaScript 代码。</div>'
    return false
  }

  panelJs.innerHTML = `<pre class="code-output">${escapeHtml(compileResult.js + '\n' + compileResult.callToMain)}</pre>`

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

  const exec = runCompiledDafnyJs(compileResult.js, compileResult.callToMain)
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
  if (!verifier || !runtimeReady || busy) return null
  const token = ++taskSeq
  setBusy(true)
  setStatus('loading', '正在验证…', '运行 Dafny + Z3')
  const start = performance.now()
  const timeLimitSeconds = Math.max(0, Math.min(600, Number(timeLimitInput.value) || 0))
  const counterexamples = counterexamplesInput.checked

  try {
    const result = await verifier.verify(model.getValue(), { timeLimitSeconds, counterexamples })
    if (token !== taskSeq) return null
    const duration = Math.round(performance.now() - start)
    renderDiagnostics(result, duration)
    setStatus(
      result.verified ? 'ok' : 'error',
      result.verified ? '验证通过' : '验证失败',
      `${result.verifiedCount} verified · ${result.errorCount} errors · ${duration} ms`,
    )
    return result
  } catch (err) {
    if (token !== taskSeq) return null
    const message = err instanceof Error ? err.message : String(err)
    if (message === 'cancelled') {
      setStatus('idle', '已取消', 'Worker 正在重置…')
      return null
    }
    setStatus('error', '验证出错', message)
    panelDiagnostics.innerHTML = `<pre class="code-output">${escapeHtml(message)}</pre>`
    return null
  } finally {
    if (token === taskSeq) setBusy(false)
  }
}

async function runCompileAndExecute(): Promise<void> {
  if (!verifier || !runtimeReady || busy) return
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
    const compileResult = await verifier.compileToJs(model.getValue())
    if (token !== taskSeq) return
    const duration = Math.round(performance.now() - start)
    const runOk = renderRunOutput(compileResult, duration)
    switchTab('output')
    setStatus(
      runOk ? 'ok' : 'error',
      runOk ? '编译运行完成' : (compileResult.ok ? '运行时异常' : '编译失败'),
      `${duration} ms`,
    )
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
  if (!verifier || !busy) return
  verifier.cancel()
  setBusy(false)
  setStatus('idle', '已取消', '可以继续编辑或重新验证')
})

exampleSelect.addEventListener('change', () => {
  const selected = DAFNY_EXAMPLES.find((e) => e.id === exampleSelect.value)
  if (!selected) return
  localStorage.setItem(STORAGE_EXAMPLE_KEY, selected.id)
  model.setValue(selected.code)
  localStorage.setItem(STORAGE_CODE_KEY, selected.code)
  monaco.editor.setModelMarkers(model, 'dafny', [])
  if (runtimeReady) void runVerify()
})

resetBtn.addEventListener('click', () => {
  const selected = DAFNY_EXAMPLES.find((e) => e.id === exampleSelect.value) ?? DAFNY_EXAMPLES[0]
  model.setValue(selected.code)
  localStorage.setItem(STORAGE_CODE_KEY, selected.code)
  if (runtimeReady) void runVerify()
})

model.onDidChangeContent(() => {
  localStorage.setItem(STORAGE_CODE_KEY, model.getValue())
  if (!autoVerifyInput.checked || !runtimeReady) return
  if (autoTimer !== null) window.clearTimeout(autoTimer)
  autoTimer = window.setTimeout(() => {
    autoTimer = null
    if (!busy) void runVerify()
  }, 700)
})

editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
  switchTab('diagnostics')
  void runVerify()
})

editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => {
  void runCompileAndExecute()
})

async function boot(): Promise<void> {
  panelDiagnostics.innerHTML = '<div class="empty-state">正在初始化 Dafny .NET WASM 与 Z3 求解器，首次加载约 66 MB，请稍候…</div>'
  panelOutput.innerHTML = '<div class="empty-state">点击顶部「编译运行」按钮，将验证通过的 Dafny 程序编译为 JavaScript 并执行。</div>'
  panelJs.innerHTML = '<div class="empty-state">运行「编译运行」后，可在此查看 Dafny 翻译出的 JavaScript 源码。</div>'

  const runtimeUrl = new URL('./dafny-runtime/', window.location.href).href
  try {
    verifier = await createVerifier({
      runtimeUrl,
      onProgress(detail) {
        const pct = detail.totalBytes > 0
          ? Math.min(100, Math.round((detail.loadedBytes / detail.totalBytes) * 100))
          : 0
        const loadedMb = (detail.loadedBytes / (1024 * 1024)).toFixed(1)
        const totalMb = (detail.totalBytes / (1024 * 1024)).toFixed(1)
        progressFill.style.width = `${pct}%`
        setStatus('loading', detail.stage, `${loadedMb} / ${totalMb} MB (${pct}%)`)
      },
    })
    runtimeReady = true
    progressTrack.hidden = true
    setBusy(false)
    setStatus('ok', '运行时就绪', '可以开始验证')
    await runVerify()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    setStatus('error', '初始化失败', message)
    panelDiagnostics.innerHTML = `<pre class="code-output">${escapeHtml(message)}</pre>`
  }
}

void boot()
