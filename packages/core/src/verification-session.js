/** Serializes calls and keeps validation and disposal consistent across backends. */
export function 创建会话(验证, 释放, 扩展 = {}) {
  let 已释放 = false
  let 队列 = Promise.resolve()

  function 校验源码(源码) {
    if (typeof 源码 !== 'string') throw new TypeError('Dafny source must be a string.')
  }

  function 入队(任务) {
    let 请求 = 队列.then(() => {
      if (已释放 === true) throw new Error('The Dafny verifier has been disposed.')
      return 任务()
    })
    队列 = 请求.then(
      () => {},
      () => {},
    )
    return 请求
  }

  function 调用扩展(名称, 源码) {
    try {
      校验源码(源码)
    } catch (错误) {
      return Promise.reject(错误)
    }
    if (typeof 扩展[名称] !== 'function') {
      return Promise.reject(new Error(名称 + ' is not supported by this backend.'))
    }
    return 入队(() => 扩展[名称](源码))
  }

  return Object.freeze({
    verify(源码, 参数 = {}) {
      try {
        校验源码(源码)
      } catch (错误) {
        return Promise.reject(错误)
      }
      let { timeLimitSeconds = 0, counterexamples = false } = 参数
      if (Number.isInteger(timeLimitSeconds) === false || timeLimitSeconds < 0 || timeLimitSeconds > 2147483647) {
        return Promise.reject(new RangeError('timeLimitSeconds must be a non-negative 32-bit integer.'))
      }
      return 入队(() => 验证(源码, { timeLimitSeconds, counterexamples: counterexamples === true }))
    },
    compileToJs(源码) {
      return 调用扩展('compileToJs', 源码)
    },
    symbols(源码) {
      return 调用扩展('symbols', 源码)
    },
    cancel() {
      if (已释放 === true) return
      扩展.cancel?.()
    },
    dispose() {
      if (已释放 === true) return
      已释放 = true
      释放()
    },
  })
}
