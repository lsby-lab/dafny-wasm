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

  /** 各段转成运行时使用的 [起始行, 行数]；空列表表示整份源码是一段。 */
  function 转换分段(分段列表 = []) {
    return JSON.stringify(
      分段列表.map(({ line, lineCount }) => {
        if ([line, lineCount].every((值) => Number.isInteger(值) && 值 > 0) === false) {
          throw new RangeError('A section needs a positive line and lineCount.')
        }
        return [line, lineCount]
      }),
    )
  }

  /** 项目文件转成运行时使用的 JSON；单文件时为 null。名称是相对项目根目录的路径。 */
  function 转换项目({ file, files } = {}) {
    if (file === undefined && files === undefined) return null
    let 文件表 = files ?? {}
    for (let 名称 of [file ?? 'input.dfy', ...Object.keys(文件表)]) {
      let 有效 =
        typeof 名称 === 'string' &&
        /[\\:\0]/.test(名称) === false &&
        名称.split('/').every((段) => 段 !== '' && 段 !== '.' && 段 !== '..')
      if (有效 === false) throw new RangeError('A file name must be a relative path inside the project: ' + 名称)
    }
    if (Object.values(文件表).some((文本) => typeof 文本 !== 'string')) {
      throw new TypeError('The text of a file must be a string.')
    }
    return JSON.stringify({ file, files: 文件表 })
  }

  function 调用扩展(名称, 源码, 准备参数 = () => []) {
    let 参数
    try {
      校验源码(源码)
      参数 = 准备参数()
    } catch (错误) {
      return Promise.reject(错误)
    }
    if (typeof 扩展[名称] !== 'function') {
      return Promise.reject(new Error(名称 + ' is not supported by this backend.'))
    }
    return 入队(() => 扩展[名称](源码, ...参数))
  }

  return Object.freeze({
    verify(源码, 参数 = {}) {
      let project
      try {
        校验源码(源码)
        project = 转换项目(参数)
      } catch (错误) {
        return Promise.reject(错误)
      }
      let { timeLimitSeconds = 0, counterexamples = false } = 参数
      if (Number.isInteger(timeLimitSeconds) === false || timeLimitSeconds < 0 || timeLimitSeconds > 2147483647) {
        return Promise.reject(new RangeError('timeLimitSeconds must be a non-negative 32-bit integer.'))
      }
      return 入队(() => 验证(源码, { timeLimitSeconds, counterexamples: counterexamples === true, project }))
    },
    compileToJs(源码, 选项) {
      return 调用扩展('compileToJs', 源码, () => [转换项目(选项)])
    },
    symbols(源码, { recover = false, sections, ...项目 } = {}) {
      return 调用扩展('symbols', 源码, () => [recover === true ? 转换分段(sections) : null, 转换项目(项目)])
    },
    completions(源码, 位置, { sections, ...项目 } = {}) {
      return 调用扩展('completions', 源码, () => {
        let { line, column } = 位置
        let 行文本 = Number.isInteger(line) ? 源码.split('\n')[line - 1] : undefined
        if (行文本 === undefined || Number.isInteger(column) === false || column < 1 || column > 行文本.length + 1) {
          throw new RangeError('The position is outside the source.')
        }
        return [{ line, column }, 转换分段(sections), 转换项目(项目)]
      })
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
