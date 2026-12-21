export type {
  CompileToJsResult,
  CompletionItem,
  CompletionKind,
  CompletionsOptions,
  CompletionsResult,
  CounterexampleState,
  Diagnostic,
  LineRange,
  ProgressDetail,
  SourcePosition,
  SourceSpan,
  SymbolOccurrence,
  SymbolsOptions,
  SymbolsResult,
  VerifyOptions,
} from './index.js'

import type {
  CreateVerifierOptions as WasmOptions,
  DeclarationResult,
  Verifier as WasmVerifier,
  VerifyOptions,
  VerifyResult as WasmResult,
} from './index.js'

export type CreateVerifierOptions = WasmOptions & {
  /** Auto uses an installed Dafny when available and otherwise starts WASM. */
  backend?: 'auto' | 'native' | 'wasm'
  /** Executable to use in native or auto mode instead of searching PATH. */
  dafnyPath?: string
}

export type VerifyResult = Omit<WasmResult, 'smtExchangeCount' | 'declarations'> & {
  /** Native Dafny does not report this counter. */
  smtExchangeCount: number | null
  /** Only the WASM backend reports the declarations; empty otherwise. */
  declarations: DeclarationResult[]
}

export type Verifier = Omit<WasmVerifier, 'verify'> & {
  verify(source: string, options?: VerifyOptions): Promise<VerifyResult>
}

export function createVerifier(options?: CreateVerifierOptions): Promise<Verifier>
