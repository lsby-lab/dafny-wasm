import BigNumber from 'bignumber.js'

export type RunJsResult = {
  ok: boolean
  output: string
  error: string | null
  durationMs: number
}

/**
 * Runs JavaScript emitted by Dafny's `compileToJs` in an isolated Function scope
 * while capturing stdout writes from Dafny's runtime.
 */
export function runCompiledDafnyJs(js: string, callToMain: string): RunJsResult {
  const chunks: string[] = []
  const append = (value: unknown) => {
    chunks.push(typeof value === 'string' ? value : String(value))
  }

  const fakeProcess = {
    argv: ['dafny-playground'],
    stdout: { write: (chunk: unknown) => { append(chunk); return true } },
    stderr: { write: (chunk: unknown) => { append(chunk); return true } },
    exit: (code = 0) => {
      throw new Error(`Program exited with code ${code}`)
    },
  }

  const fakeRequire = (id: string) => {
    if (id === 'process' || id === 'node:process') return fakeProcess
    if (id === 'bignumber.js') return BigNumber
    throw new Error(`Unsupported require("${id}") in browser playground runner`)
  }

  const fakeConsole = {
    log: (...args: unknown[]) => append(args.map(String).join(' ') + '\n'),
    info: (...args: unknown[]) => append(args.map(String).join(' ') + '\n'),
    warn: (...args: unknown[]) => append(args.map(String).join(' ') + '\n'),
    error: (...args: unknown[]) => append(args.map(String).join(' ') + '\n'),
  }

  const start = performance.now()
  try {
    const wrapped = `"use strict";\n${js}\n${callToMain}`
    const fn = new Function('require', 'process', 'console', wrapped) as (
      req: (id: string) => unknown,
      proc: typeof fakeProcess,
      cons: typeof fakeConsole,
    ) => void
    fn(fakeRequire, fakeProcess, fakeConsole)
    return {
      ok: true,
      output: chunks.join(''),
      error: null,
      durationMs: Math.round(performance.now() - start),
    }
  } catch (err) {
    return {
      ok: false,
      output: chunks.join(''),
      error: err instanceof Error ? err.message : String(err),
      durationMs: Math.round(performance.now() - start),
    }
  }
}
