import { 执行SMT } from './z3-eval.js'

/**
 * 管理每个求解器的 Z3 上下文，供 .NET 端的 dafnyZ3 接口使用。
 *
 * Z3 在另一个线程中求值，而 Boogie 得到结论后会再发一次确认请求，不等回复就关闭求解器。
 * 这时直接释放上下文，Z3 会访问已释放的内存；紧接着的下一次求值也会与它重叠。
 * 所以求值与关闭按提交顺序逐个执行，上下文只在没有求值进行时释放。
 */
export function 创建求解器表(em, Z3) {
  let 上下文表 = new Map()
  let 队列 = Promise.resolve()

  function 排队(任务) {
    let 工作 = 队列.then(任务)
    队列 = 工作.then(
      () => {},
      () => {},
    )
    return 工作
  }

  function 获得上下文(求解器) {
    let 上下文 = 上下文表.get(求解器)
    if (上下文 !== undefined) return 上下文
    let 配置 = Z3.mk_config()
    try {
      上下文 = Z3.mk_context_rc(配置)
    } finally {
      Z3.del_config(配置)
    }
    上下文表.set(求解器, 上下文)
    return 上下文
  }

  function 释放(求解器) {
    let 上下文 = 上下文表.get(求解器)
    if (上下文 === undefined) return
    上下文表.delete(求解器)
    Z3.del_context(上下文)
  }

  return {
    evaluate(求解器, 代码) {
      return 排队(() => 执行SMT(em, 获得上下文(求解器), 代码))
    },
    close(求解器) {
      void 排队(() => 释放(求解器))
    },
    closeAll() {
      void 排队(() => {
        for (let 求解器 of [...上下文表.keys()]) 释放(求解器)
      })
    },
  }
}
