/**
 * 在 Z3 工作线程中执行 SMT-LIB 代码。
 * z3-solver 的 eval_smtlib2_string 用 ccall 把字符串放在临时栈上，调用返回时栈已收回，而 Z3 线程仍在读取，
 * 之后的任何调用都可能覆盖它，使正确的程序偶尔验证失败。这里在堆上分配字符串，执行结束后才释放。
 * tools/fetch-runtime.mjs 对浏览器运行时的 z3-api.js 做同样的修正。
 */
export async function 执行SMT(em, 上下文, 代码) {
  let 字节 = new TextEncoder().encode(代码 + '\0')
  let 指针 = em._malloc(字节.length)
  if (指针 === 0) throw new Error('Z3 ran out of memory while receiving an SMT script.')
  try {
    em.HEAPU8.set(字节, 指针)
    return await em.async_call(em._async_Z3_eval_smtlib2_string, 上下文, 指针)
  } finally {
    em._free(指针)
  }
}
