/**
 * 语言服务器使用的两个 Dafny 实例。查询与验证分开，验证进行中仍能悬停和补全。
 * 实例在第一次使用时创建，出错后丢弃，下一次使用新的。
 */
export class 实例组 {
  #创建
  #查询 = null
  #验证 = null
  #已释放 = false

  constructor(创建) {
    this.#创建 = 创建
  }

  #启动() {
    if (this.#已释放 === true) throw new Error('The Dafny language server has been shut down.')
    return Promise.resolve(this.#创建())
  }

  async 查询(任务) {
    let 当前 = (this.#查询 ??= this.#启动())
    try {
      return 检查结果(await 任务(await 当前))
    } catch (错误) {
      if (this.#查询 === 当前) this.#查询 = null
      丢弃(当前)
      throw 错误
    }
  }

  /** 被取消时返回 null。 */
  async 验证(任务) {
    let 当前 = (this.#验证 ??= { 实例: this.#启动(), 已取消: false })
    try {
      let 结果 = await 任务(await 当前.实例)
      return 当前.已取消 === true ? null : 检查结果(结果)
    } catch (错误) {
      if (当前.已取消 === true) return null
      if (this.#验证 === 当前) this.#验证 = null
      丢弃(当前.实例)
      throw 错误
    }
  }

  /** Dafny 不能中途停下验证，只能丢弃实例；立即准备新的，下一次验证不必等待启动。 */
  取消验证() {
    let 当前 = this.#验证
    if (当前 === null) return
    当前.已取消 = true
    丢弃(当前.实例)
    this.#验证 = this.#已释放 === true ? null : { 实例: this.#启动(), 已取消: false }
    this.#验证?.实例.catch(() => {})
  }

  释放() {
    this.#已释放 = true
    if (this.#查询 !== null) 丢弃(this.#查询)
    this.取消验证()
  }
}

function 检查结果(结果) {
  if (结果.stage === 'exception') {
    throw new Error('Dafny failed: ' + 结果.diagnostics.map(({ message }) => message).join('\n'))
  }
  return 结果
}

function 丢弃(实例) {
  实例.then(
    (验证器) => 验证器.dispose(),
    () => {},
  )
}
