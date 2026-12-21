import * as monaco from 'monaco-editor'
import { DAFNY_LANGUAGE_ID } from './dafny-language'

export const ROOT_URI = 'file:///project/'
export const MAIN_FILE = 'Main.dfy'

const STORAGE_FILES_KEY = 'dafny-wasm-playground:files'
/** 只支持单个文件时使用的键。 */
const STORAGE_CODE_KEY = 'dafny-wasm-playground:code'

type Files = Record<string, string>
type ProjectEvents = {
  opened: (model: monaco.editor.ITextModel) => void
  closed: (model: monaco.editor.ITextModel) => void
  activated: (model: monaco.editor.ITextModel) => void
  changed: () => void
}

function readStoredFiles(): Files | null {
  const stored = localStorage.getItem(STORAGE_FILES_KEY)
  if (stored !== null) {
    try {
      const files = JSON.parse(stored) as Files
      if (typeof files[MAIN_FILE] === 'string') return files
    } catch {
      // 存储内容损坏时使用示例。
    }
  }
  const code = localStorage.getItem(STORAGE_CODE_KEY)
  return code === null ? null : { [MAIN_FILE]: code }
}

/** 编辑器里的全部文件。每个文件对应一个 Monaco 模型，内容保存在浏览器中。 */
export class Project {
  private readonly models = new Map<string, monaco.editor.ITextModel>()
  private activeName = MAIN_FILE

  public constructor(
    private readonly tabs: HTMLElement,
    private readonly events: ProjectEvents,
  ) {}

  public start(defaults: Files): void {
    this.load(readStoredFiles() ?? defaults)
  }

  public get active(): monaco.editor.ITextModel {
    return this.models.get(this.activeName)!
  }

  public nameOf(uri: monaco.Uri): string | null {
    return [...this.models].find(([, model]) => model.uri.toString() === uri.toString())?.[0] ?? null
  }

  /** 换成另一组文件；同名文件保留模型，编辑器不必重新打开。 */
  public replace(files: Files): void {
    for (const name of [...this.models.keys()]) if (!(name in files)) this.dispose(name)
    this.load(files)
  }

  public activate(name: string): void {
    if (!this.models.has(name)) return
    this.activeName = name
    this.render()
    this.events.activated(this.active)
  }

  private load(files: Files): void {
    // 被引入的文件先打开，主文件第一次检查时就能找到它们。
    for (const name of Object.keys(files).sort((a, b) => Number(a === MAIN_FILE) - Number(b === MAIN_FILE))) {
      const existing = this.models.get(name)
      if (existing) existing.setValue(files[name])
      else this.add(name, files[name])
    }
    this.save()
    this.activate(MAIN_FILE)
  }

  private add(name: string, text: string): void {
    const uri = monaco.Uri.parse(ROOT_URI + name.split('/').map(encodeURIComponent).join('/'))
    const model = monaco.editor.createModel(text, DAFNY_LANGUAGE_ID, uri)
    model.onDidChangeContent(() => {
      this.save()
      this.events.changed()
    })
    this.models.set(name, model)
    this.events.opened(model)
  }

  private dispose(name: string): void {
    const model = this.models.get(name)!
    this.models.delete(name)
    this.events.closed(model)
    if (this.activeName === name) this.activate(MAIN_FILE)
    model.dispose()
  }

  private save(): void {
    const files = Object.fromEntries([...this.models].map(([name, model]) => [name, model.getValue()]))
    localStorage.setItem(STORAGE_FILES_KEY, JSON.stringify(files))
  }

  private create(): void {
    const answer = window.prompt('新文件的路径，例如 Lib/Stack.dfy')?.trim()
    if (!answer) return
    const name = answer.toLowerCase().endsWith('.dfy') ? answer : answer + '.dfy'
    const valid = !/[\\:?#]/.test(name) && name.split('/').every((part) => !['', '.', '..'].includes(part))
    if (!valid || this.models.has(name)) {
      window.alert(valid ? '已经有这个文件了。' : '路径只能是项目内的相对路径。')
      return
    }
    this.add(name, '')
    this.save()
    this.activate(name)
  }

  private render(): void {
    const names = [...this.models.keys()].sort(
      (a, b) => Number(b === MAIN_FILE) - Number(a === MAIN_FILE) || a.localeCompare(b),
    )
    this.tabs.replaceChildren(
      ...names.map((name) => {
        const tab = document.createElement('div')
        tab.className = 'file-tab' + (name === this.activeName ? ' active' : '')
        const open = document.createElement('button')
        open.type = 'button'
        open.textContent = name
        open.addEventListener('click', () => this.activate(name))
        tab.append(open)
        if (name !== MAIN_FILE) {
          const remove = document.createElement('button')
          remove.type = 'button'
          remove.textContent = '×'
          remove.title = `删除 ${name}`
          remove.addEventListener('click', () => {
            if (!window.confirm(`删除 ${name}？内容无法恢复。`)) return
            this.dispose(name)
            this.save()
            this.render()
          })
          tab.append(remove)
        }
        return tab
      }),
    )
    const add = document.createElement('button')
    add.type = 'button'
    add.id = 'new-file-btn'
    add.className = 'new-file'
    add.textContent = '＋ 新建文件'
    add.addEventListener('click', () => this.create())
    this.tabs.append(add)
  }
}
