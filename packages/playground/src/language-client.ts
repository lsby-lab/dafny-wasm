import * as monaco from 'monaco-editor'
import {
  BrowserMessageReader,
  BrowserMessageWriter,
  createProtocolConnection,
  type CodeAction,
  type CodeLens,
  type CompletionItem,
  type Diagnostic,
  type DocumentHighlight,
  type Hover,
  type InitializeResult,
  type Location,
  type MarkupContent,
  type Range,
  type SemanticTokens,
  type TextEdit,
} from 'vscode-languageserver-protocol/browser'
import {
  startBrowserLanguageServer,
  type BrowserLanguageServerOptions,
  type CompileResult,
  type LanguageServerSettings,
  type VerificationStatus,
  type VerifyRequestResult,
} from '@lsby/dafny-wasm/lsp/browser'
import { DAFNY_LANGUAGE_ID } from './dafny-language'

export type LanguageClient = {
  open: (model: monaco.editor.ITextModel) => void
  close: (model: monaco.editor.ITextModel) => void
  configure: (settings: LanguageServerSettings) => void
  verify: (model: monaco.editor.ITextModel) => Promise<VerifyRequestResult>
  cancelVerification: (model: monaco.editor.ITextModel) => void
  compile: (model: monaco.editor.ITextModel) => Promise<CompileResult>
}

// LSP 的行列从 0 开始，Monaco 的从 1 开始。
function toRange({ start, end }: Range): monaco.IRange {
  return {
    startLineNumber: start.line + 1,
    startColumn: start.character + 1,
    endLineNumber: end.line + 1,
    endColumn: end.character + 1,
  }
}

function toPosition({ lineNumber, column }: monaco.IPosition): { line: number; character: number } {
  return { line: lineNumber - 1, character: column - 1 }
}

function toMarker(diagnostic: Diagnostic): monaco.editor.IMarkerData {
  const severities = {
    1: monaco.MarkerSeverity.Error,
    2: monaco.MarkerSeverity.Warning,
    3: monaco.MarkerSeverity.Info,
    4: monaco.MarkerSeverity.Hint,
  }
  return {
    ...toRange(diagnostic.range),
    severity: severities[diagnostic.severity ?? 1],
    message: String(diagnostic.message),
    source: diagnostic.source,
    relatedInformation: diagnostic.relatedInformation?.map(({ location, message }) => ({
      ...toRange(location.range),
      resource: monaco.Uri.parse(location.uri),
      message,
    })),
  }
}

// LSP 与 Monaco 的补全种类编号不同，只需要服务器会给出的几种。
const COMPLETION_KINDS: Record<number, monaco.languages.CompletionItemKind> = {
  2: monaco.languages.CompletionItemKind.Method,
  3: monaco.languages.CompletionItemKind.Function,
  4: monaco.languages.CompletionItemKind.Constructor,
  5: monaco.languages.CompletionItemKind.Field,
  6: monaco.languages.CompletionItemKind.Variable,
  7: monaco.languages.CompletionItemKind.Class,
  9: monaco.languages.CompletionItemKind.Module,
  14: monaco.languages.CompletionItemKind.Keyword,
}

/** 在当前页面启动 Dafny 语言服务器，并把它的功能注册到 Monaco。 */
export async function startLanguageClient(options: BrowserLanguageServerOptions): Promise<LanguageClient> {
  const channel = new MessageChannel()
  startBrowserLanguageServer(channel.port1, options)
  const connection = createProtocolConnection(
    new BrowserMessageReader(channel.port2),
    new BrowserMessageWriter(channel.port2),
  )
  const verified = new monaco.Emitter<void>()

  connection.onNotification('textDocument/publishDiagnostics', (params: { uri: string; diagnostics: Diagnostic[] }) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(params.uri))
    if (model) monaco.editor.setModelMarkers(model, 'dafny', params.diagnostics.map(toMarker))
  })
  connection.onNotification('dafny/verificationStatus', ({ status }: VerificationStatus) => {
    if (status !== 'resolving' && status !== 'verifying') verified.fire()
  })
  connection.onNotification('window/logMessage', ({ message }: { message: string }) => console.error(message))
  connection.listen()

  const { capabilities }: InitializeResult = await connection.sendRequest('initialize', {
    processId: null,
    rootUri: options.rootUri ?? null,
    capabilities: { textDocument: { publishDiagnostics: { relatedInformation: true } } },
    // 页面自己决定何时验证。
    initializationOptions: { verification: 'off' },
  })
  void connection.sendNotification('initialized', {})

  const documentOf = (model: monaco.editor.ITextModel) => ({ textDocument: { uri: model.uri.toString() } })
  function request<T>(method: string, model: monaco.editor.ITextModel, params: object = {}): Promise<T> {
    return connection.sendRequest(method, { ...documentOf(model), ...params })
  }

  const { languages } = monaco
  languages.registerHoverProvider(DAFNY_LANGUAGE_ID, {
    async provideHover(model, position) {
      const hover = await request<Hover | null>('textDocument/hover', model, { position: toPosition(position) })
      if (!hover) return null
      return {
        contents: [{ value: (hover.contents as MarkupContent).value }],
        range: hover.range && toRange(hover.range),
      }
    },
  })
  const toLocation = ({ uri, range }: Location) => ({ uri: monaco.Uri.parse(uri), range: toRange(range) })
  languages.registerDefinitionProvider(DAFNY_LANGUAGE_ID, {
    async provideDefinition(model, position) {
      const found = await request<Location[]>('textDocument/definition', model, { position: toPosition(position) })
      return found.map(toLocation)
    },
  })
  languages.registerReferenceProvider(DAFNY_LANGUAGE_ID, {
    async provideReferences(model, position, context) {
      const params = { position: toPosition(position), context }
      return (await request<Location[]>('textDocument/references', model, params)).map(toLocation)
    },
  })
  languages.registerDocumentHighlightProvider(DAFNY_LANGUAGE_ID, {
    async provideDocumentHighlights(model, position) {
      const params = { position: toPosition(position) }
      const found = await request<DocumentHighlight[]>('textDocument/documentHighlight', model, params)
      return found.map(({ range }) => ({ range: toRange(range) }))
    },
  })
  languages.registerCompletionItemProvider(DAFNY_LANGUAGE_ID, {
    triggerCharacters: ['.'],
    async provideCompletionItems(model, position) {
      const items = await request<CompletionItem[]>('textDocument/completion', model, {
        position: toPosition(position),
      })
      return {
        suggestions: items.map(({ label, kind, detail, sortText, textEdit }) => ({
          label,
          detail,
          sortText,
          kind: COMPLETION_KINDS[kind ?? 6],
          insertText: label,
          range: toRange((textEdit as TextEdit).range),
        })),
      }
    },
  })
  languages.registerDocumentSemanticTokensProvider(DAFNY_LANGUAGE_ID, {
    getLegend: () => capabilities.semanticTokensProvider!.legend,
    async provideDocumentSemanticTokens(model) {
      const { data } = await request<SemanticTokens>('textDocument/semanticTokens/full', model)
      return { data: new Uint32Array(data) }
    },
    releaseDocumentSemanticTokens() {},
  })
  languages.registerCodeLensProvider(DAFNY_LANGUAGE_ID, {
    onDidChange: (listener) => verified.event(() => listener(undefined as never)),
    async provideCodeLenses(model) {
      const lenses = await request<CodeLens[]>('textDocument/codeLens', model)
      return {
        lenses: lenses.map(({ range, command }) => ({
          range: toRange(range),
          command: { id: '', title: command!.title },
        })),
        dispose() {},
      }
    },
  })
  languages.registerCodeActionProvider(DAFNY_LANGUAGE_ID, {
    async provideCodeActions(model, range) {
      const params = {
        range: { start: toPosition(range.getStartPosition()), end: toPosition(range.getEndPosition()) },
        context: { diagnostics: [] },
      }
      const actions = await request<CodeAction[]>('textDocument/codeAction', model, params)
      return {
        actions: actions.map(({ title, kind, diagnostics, edit }) => ({
          title,
          kind,
          diagnostics: diagnostics?.map(toMarker),
          edit: {
            edits: Object.entries(edit!.changes!).flatMap(([uri, edits]) =>
              edits.map(({ range: place, newText }) => ({
                resource: monaco.Uri.parse(uri),
                versionId: undefined,
                textEdit: { range: toRange(place), text: newText },
              })),
            ),
          },
        })),
        dispose() {},
      }
    },
  })

  const listeners = new Map<string, monaco.IDisposable>()
  return {
    open(model) {
      const { textDocument } = documentOf(model)
      void connection.sendNotification('textDocument/didOpen', {
        textDocument: {
          ...textDocument,
          languageId: DAFNY_LANGUAGE_ID,
          version: model.getVersionId(),
          text: model.getValue(),
        },
      })
      const listener = model.onDidChangeContent(({ changes, versionId }) => {
        void connection.sendNotification('textDocument/didChange', {
          textDocument: { ...textDocument, version: versionId },
          contentChanges: changes.map(({ range, text }) => ({
            range: {
              start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
              end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
            },
            text,
          })),
        })
      })
      listeners.set(textDocument.uri, listener)
    },
    close(model) {
      const { textDocument } = documentOf(model)
      listeners.get(textDocument.uri)?.dispose()
      listeners.delete(textDocument.uri)
      void connection.sendNotification('textDocument/didClose', { textDocument })
    },
    configure: (settings) =>
      void connection.sendNotification('workspace/didChangeConfiguration', { settings: { dafny: settings } }),
    verify: (model) => request<VerifyRequestResult>('dafny/verify', model),
    cancelVerification: (model) => void connection.sendNotification('dafny/cancelVerification', documentOf(model)),
    compile: (model) => request<CompileResult>('dafny/compile', model),
  }
}
