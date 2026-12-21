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

export type VerifyOptions = {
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

export type SymbolOccurrence = {
  range: SourceSpan
  /** Dafny symbol kind such as Function, Method, Variable or EnumMember. */
  kind: string | null
  /** The declaration as shown on hover. */
  description: string | null
  /** Where the symbol is declared, or null for built-in symbols. */
  definition: SourceSpan | null
  isDefinition: boolean
}

export type SymbolsResult = {
  resolved: boolean
  /** Symbols are empty when this is "parse"; type errors still yield symbols. */
  stage: string
  symbols: SymbolOccurrence[]
  diagnostics: Diagnostic[]
}

export type VerifyResult = {
  verified: boolean
  verifiedCount: number
  errorCount: number
  diagnostics: Diagnostic[]
  stage: string
  smtExchangeCount: number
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
  compileToJs(source: string): Promise<CompileToJsResult>
  /** Parses and resolves without verifying. Only the WASM backend supports it. */
  symbols(source: string): Promise<SymbolsResult>
  cancel(): void
  dispose(): void
}

export function createVerifier(options?: CreateVerifierOptions): Promise<Verifier>
