export type ProgressDetail = {
  stage: string
  loadedBytes: number
  totalBytes: number
}

export type CreateVerifierOptions = {
  /** Directory containing the runtime assets. Node accepts local file URLs. */
  runtimeUrl?: string | URL
  /** Progress updates while downloading and starting the browser WASM runtime. */
  onProgress?: (detail: ProgressDetail) => void
}

/** The files of a program. Without them the source stands alone and cannot use `include`. */
export type ProjectOptions = {
  /** Path of the source inside the project, such as "src/Main.dfy". Includes are relative to it. */
  file?: string
  /** Text of the files that can be included, by path. Entries that are not needed are ignored. */
  files?: Readonly<Record<string, string>>
}

export type VerifyOptions = ProjectOptions & {
  /** Time limit per verification obligation in seconds. Zero uses the Dafny default. */
  timeLimitSeconds?: number
  counterexamples?: boolean
}

export type CounterexampleState = {
  name: string
  line: number
  column: number
  isInitial: boolean
  assumption: string
}

export type Diagnostic = {
  severity: string
  source: string
  message: string
  line: number | null
  column: number | null
  counterexample?: CounterexampleState[]
  /** Exclusive end of the reported range. Only the WASM backend provides it. */
  end?: SourcePosition
  /** The file the location is in, when that is not the source itself. */
  file?: string
  /** Places that explain the diagnostic, such as the contract that could not be proved. WASM only. */
  related?: RelatedLocation[]
  /** The condition that could not be proved, when it can be written at this place. WASM only. */
  condition?: string
  /** Insertions that state the condition elsewhere. They help to find the cause; neither has to be right. WASM only. */
  fixes?: SuggestedFix[]
}

export type RelatedLocation = {
  message: string
  range: SourceSpan
  /** The file the range is in, when that is not the source itself. */
  file?: string
}

export type SuggestedFix = {
  title: string
  line: number
  column: number
  /** The text to insert at the position. */
  text: string
}

/** One-based line and column, in UTF-16 units. */
export type SourcePosition = {
  line: number
  column: number
}

export type SourceSpan = {
  line: number
  column: number
  endLine: number
  /** Exclusive. */
  endColumn: number
}

/** A range together with its file, which is absent for the source itself. */
export type DefinitionSpan = SourceSpan & { file?: string }

export type SymbolOccurrence = {
  range: SourceSpan
  /** Dafny symbol kind such as Function, Method, Variable or EnumMember. */
  kind: string | null
  /** The declaration as shown on hover. */
  description: string | null
  /** Where the symbol is declared, or null for built-in symbols. */
  definition: DefinitionSpan | null
  isDefinition: boolean
}

/** Whole lines of the source; the first line is 1. */
export type LineRange = {
  line: number
  lineCount: number
}

export type SymbolsOptions = ProjectOptions & {
  /** Work around syntax errors instead of returning no symbols. */
  recover?: boolean
  /**
   * Parts of the source that are complete declarations on their own. A syntax error in one part then cannot
   * affect the others. Lines outside of all parts must be blank. Defaults to the whole source.
   */
  sections?: readonly LineRange[]
}

export type SymbolsResult = {
  resolved: boolean
  /** Symbols are empty when this is "parse"; type errors still yield symbols. */
  stage: string
  /** The source has syntax errors, and the symbols come from the parts that could be kept. */
  recovered: boolean
  symbols: SymbolOccurrence[]
  diagnostics: Diagnostic[]
}

export type CompletionKind =
  'variable' | 'field' | 'function' | 'method' | 'constructor' | 'type' | 'module' | 'keyword'

export type CompletionItem = {
  name: string
  kind: CompletionKind
  /** The declaration as shown on hover, or null for keywords and built-in types. */
  description: string | null
}

export type CompletionsOptions = Omit<SymbolsOptions, 'recover'>

export type CompletionsResult = {
  /** Either "completed" or, when Dafny failed internally, "exception". */
  stage: string
  /** Not filtered by the letters already typed. The nearest declarations come first. */
  items: CompletionItem[]
  diagnostics: Diagnostic[]
}

export type DeclarationResult = {
  /** Full name, such as "Stack.Push". */
  name: string
  /** The name at its declaration. */
  range: SourceSpan
  /** The file the declaration is in, when that is not the source itself. */
  file?: string
  outcome: 'verified' | 'failed' | 'timeout' | 'inconclusive'
  milliseconds: number
  assertionCount: number
}

export type VerifyResult = {
  verified: boolean
  verifiedCount: number
  errorCount: number
  diagnostics: Diagnostic[]
  stage: string
  smtExchangeCount: number
  /**
   * One entry for each declaration that was checked, in source order. Declarations with nothing to
   * prove are left out, and included files are not checked.
   */
  declarations: DeclarationResult[]
}

export type CompileToJsResult = {
  ok: boolean
  stage: string
  hasMain: boolean
  js: string
  callToMain: string
  errorCount: number
  diagnostics: Diagnostic[]
}

export type Verifier = {
  verify(source: string, options?: VerifyOptions): Promise<VerifyResult>
  compileToJs(source: string, options?: ProjectOptions): Promise<CompileToJsResult>
  /** Parses and resolves without verifying. Only the WASM backend supports it. */
  symbols(source: string, options?: SymbolsOptions): Promise<SymbolsResult>
  /**
   * Lists members after a dot, and otherwise the names in scope. The source may be incomplete.
   * Only the WASM backend supports it.
   */
  completions(source: string, position: SourcePosition, options?: CompletionsOptions): Promise<CompletionsResult>
  cancel(): void
  dispose(): void
}

export function createVerifier(options?: CreateVerifierOptions): Promise<Verifier>
