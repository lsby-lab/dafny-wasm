export type CreateVerifierOptions = {
  /** Directory containing the runtime assets. Node accepts local file URLs. */
  runtimeUrl?: string | URL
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
}

export type VerifyResult = {
  verified: boolean
  verifiedCount: number
  errorCount: number
  diagnostics: Diagnostic[]
  stage: string
  smtExchangeCount: number
}

export type Verifier = {
  verify(source: string, options?: VerifyOptions): Promise<VerifyResult>
  dispose(): void
}

export function createVerifier(options?: CreateVerifierOptions): Promise<Verifier>
