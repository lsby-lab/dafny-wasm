import { createDafny } from '../runtime/dafny-browser.js'

/** Creates a verifier that serializes calls to its isolated runtime. */
export async function 打开验证器(创建工作线程, 选项) {
  let 工作线程
  let 验证器
  try {
    验证器 = await createDafny({
      baseUrl: 选项.runtimeUrl,
      maxRespawns: 0,
      workerFactory: (地址) => {
        工作线程 = 创建工作线程(地址)
        return 工作线程
      },
    })
  } catch (错误) {
    工作线程?.terminate()
    throw 错误
  }

  let 已释放 = false
  let 队列 = Promise.resolve()
  return Object.freeze({
    verify(源码, 参数 = {}) {
      if (typeof 源码 !== 'string') return Promise.reject(new TypeError('Dafny source must be a string.'))
      let { timeLimitSeconds = 0, counterexamples = false } = 参数
      if (Number.isInteger(timeLimitSeconds) === false || timeLimitSeconds < 0 || timeLimitSeconds > 2147483647) {
        return Promise.reject(new RangeError('timeLimitSeconds must be a non-negative 32-bit integer.'))
      }

      let 请求 = 队列.then(() => {
        if (已释放 === true) throw new Error('The Dafny verifier has been disposed.')
        return 验证器.verify(源码, { timeLimitSeconds, counterexamples })
      })
      队列 = 请求.then(() => {}, () => {})
      return 请求
    },
    dispose() {
      已释放 = true
      验证器.terminate()
    },
  })
}
