// z3-solver 4.16's browser-facing init() ignores module options, so the pthread build looks for its
// wasm at the page root. Drive the low-level init with our own Module config instead. z3-built.js
// must already be loaded as a classic script, which defines the global initZ3.
import { init as lowLevelInit } from 'z3-solver/build/low-level/index.js'
import { 执行SMT } from '../../src/z3-eval.js'

export { 创建求解器表 as createSolvers } from '../../src/z3-solvers.js'

export async function init(moduleConfig = {}) {
  let initZ3 = globalThis.initZ3
  if (typeof initZ3 !== 'function') {
    throw new Error('z3-built.js must be loaded (importScripts) before init().')
  }
  let { em, Z3 } = await lowLevelInit(() => initZ3({ ...moduleConfig }))
  return { em, Z3: { ...Z3, eval_smtlib2_string: (context, script) => 执行SMT(em, context, script) } }
}
