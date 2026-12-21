import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'
import { 执行SMT } from '../src/z3-eval.js'

/** 每次开始执行后立即用另一次调用占用同一块临时栈；字符串若没有独立保存，Z3 会读到被覆盖的内容。 */
let require = createRequire(import.meta.url)
let em, Z3, 执行
if (workerData === 'browser') {
  globalThis.initZ3 = require('z3-solver/build/z3-built.js')
  let { init } = await import('../runtime/z3-api.js')
  ;({ em, Z3 } = await init())
  执行 = Z3.eval_smtlib2_string
} else {
  ;({ em, Z3 } = await require('z3-solver').init())
  执行 = (上下文, 代码) => 执行SMT(em, 上下文, 代码)
}

function 创建上下文() {
  let 配置 = Z3.mk_config()
  try {
    return Z3.mk_context_rc(配置)
  } finally {
    Z3.del_config(配置)
  }
}

let 代码 = Array.from({ length: 400 }, (_, 序号) => `(declare-const x${序号} Int)(assert (> x${序号} ${序号}))`)
  .concat('(check-sat)')
  .join('\n')
let 占用者 = 创建上下文()
let 结果 = []
for (let 次数 = 0; 次数 < 20; 次数++) {
  let 上下文 = 创建上下文()
  let 执行中 = 执行(上下文, 代码)
  Z3.mk_string_symbol(占用者, 'z'.repeat(4000))
  结果.push((await 执行中).trim())
  Z3.del_context(上下文)
}
parentPort.postMessage(结果)
