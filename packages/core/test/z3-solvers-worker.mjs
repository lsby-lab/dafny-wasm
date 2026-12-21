import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'

/** 像 Boogie 一样发出请求后不等回复就关闭求解器，并立即开始下一个求解器的求值。 */
let require = createRequire(import.meta.url)
let em, Z3, 创建求解器表
if (workerData === 'browser') {
  globalThis.initZ3 = require('z3-solver/build/z3-built.js')
  let 接口 = await import('../runtime/z3-api.js')
  ;({ em, Z3 } = await 接口.init())
  创建求解器表 = 接口.createSolvers
} else {
  ;({ em, Z3 } = await require('z3-solver').init())
  创建求解器表 = (await import('../src/z3-solvers.js')).创建求解器表
}

let 求值中 = false
let 途中释放 = 0
let 存活 = new Set()
let 原求值 = em.async_call
em.async_call = async (...参数) => {
  求值中 = true
  try {
    return await 原求值(...参数)
  } finally {
    求值中 = false
  }
}
let 求解器表 = 创建求解器表(em, {
  ...Z3,
  mk_context_rc(配置) {
    let 上下文 = Z3.mk_context_rc(配置)
    存活.add(上下文)
    return 上下文
  },
  del_context(上下文) {
    if (求值中) 途中释放++
    存活.delete(上下文)
    Z3.del_context(上下文)
  },
})

let 声明 = Array.from({ length: 400 }, (_, 序号) => `(declare-const x${序号} Int)(assert (> x${序号} ${序号}))`).join(
  '',
)
let 结果 = []
for (let 次数 = 0; 次数 < 20; 次数++) {
  let 前一个 = 求解器表.evaluate(次数 * 2, 声明 + '(check-sat)')
  while (!求值中) await Promise.resolve()
  求解器表.close(次数 * 2)
  let 后一个 = 求解器表.evaluate(次数 * 2 + 1, '(declare-const x Int)(assert (< x x))(check-sat)')
  结果.push((await Promise.all([前一个, 后一个])).map((回复) => 回复.trim()))
}
求解器表.closeAll()
await 求解器表.evaluate(-1, '(check-sat)')
求解器表.close(-1)
await new Promise((完成) => setTimeout(完成, 0))
parentPort.postMessage({ 结果, 途中释放, 剩余上下文: 存活.size })
