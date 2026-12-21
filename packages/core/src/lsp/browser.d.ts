import type { CreateVerifierOptions, DeclarationResult, VerifyResult } from '../index.js'

/** Sent as `initializationOptions`, or later as `settings.dafny` in `workspace/didChangeConfiguration`. */
export type LanguageServerSettings = {
  /** When to verify: after each change (default), after saving, or only on `dafny/verify`. */
  verification?: 'change' | 'save' | 'off'
  /** Time limit per verification obligation in seconds. Zero uses the Dafny default. */
  timeLimitSeconds?: number
  /** Add a counterexample to the message of each failed proof. */
  counterexamples?: boolean
}

/** Position as in LSP: zero-based, in UTF-16 units. */
type Position = { line: number; character: number }

/** Parameters of the `dafny/verificationStatus` notification. */
export type VerificationStatus = {
  uri: string
  version: number | null
  /**
   * "invalid" means that there are syntax or type errors, "resolved" that there are none and nothing was verified.
   * "verified" means that verification ended; `declarations` has the outcomes. "cancelled" means that no
   * result was kept, and "failed" is an internal error.
   */
  status: 'resolving' | 'resolved' | 'invalid' | 'verifying' | 'verified' | 'cancelled' | 'failed'
  declarations: (Omit<DeclarationResult, 'range' | 'file'> & { range: { start: Position; end: Position } })[]
}

/** Parameters of the `dafny/verify` and `dafny/compile` requests and the `dafny/cancelVerification` notification. */
export type DocumentParams = { textDocument: { uri: string } }

/** Result of the `dafny/verify` request; null when it was cancelled or the document changed. */
export type VerifyRequestResult = VerifyResult | null

/** Result of the `dafny/compile` request. Run `javascript` followed by `callToMain`. */
export type CompileResult = { javascript: string; callToMain: string; hasMain: boolean }

export type BrowserLanguageServerOptions = CreateVerifierOptions & {
  /** Files that can be included without being open, by path relative to the root. */
  files?: Readonly<Record<string, string>>
  /** Used when the client's `initialize` carries no root. */
  rootUri?: string
  /** Delay between the last edit and checking again. Defaults to 300 ms. */
  debounceMs?: number
}

/** Serve LSP over `port`. Pass the other end of a `MessageChannel` to your LSP client. */
export function startBrowserLanguageServer(port: MessagePort, options?: BrowserLanguageServerOptions): void
