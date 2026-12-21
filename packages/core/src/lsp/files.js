import { 扫描, 行首偏移 } from './tokens.js'

/**
 * 语言服务器已知的文件。Dafny 使用的名称就是 URI 的路径部分，因此 include 里的 `..` 和绝对路径都能对应到
 * 真实文件，也不依赖工作区根目录。Windows 盘符去掉冒号后作为第一段。
 */
export class 文件表 {
  文档 = new Map()
  #附加 = new Map()
  #地址 = new Map()
  // 客户端对每个目录的写法，不带结尾的斜杠。盘符大小写和转义方式因客户端而异。
  #目录 = new Map([['', 'file://']])
  #有盘符 = false

  constructor(读取文件) {
    this.读取文件 = 读取文件
  }

  /** 名称；不是 Dafny 源码时为 null。 */
  名称(uri) {
    let 匹配 = /^([a-z][\w+.-]*:(?:\/\/[^/]*)?)(\/?.*)$/i.exec(uri)
    if (匹配 === null) return null
    let 原文 = 匹配[2].replace(/[?#].*$/, '').replace(/^\/+/, '')
    let 路径 = decodeURIComponent(原文)
    if (路径.toLowerCase().endsWith('.dfy') === false) return null
    this.#有盘符 = /^[a-z]:\//i.test(路径)
    if (this.#有盘符 === true) 路径 = 路径[0].toLowerCase() + 路径.slice(2)
    if (this.#地址.has(路径) === false) {
      this.#地址.set(路径, uri)
      this.#记录目录(匹配[1], 原文.split('/'), 路径.split('/'))
    }
    return 路径
  }

  #记录目录(前缀, 原段, 段) {
    this.#目录.set('', 前缀)
    for (let 数量 = 1; 数量 < 段.length; 数量++) {
      this.#目录.set(段.slice(0, 数量).join('/'), [前缀, ...原段.slice(0, 数量)].join('/'))
    }
  }

  /** 写法与客户端一致：用过的地址直接返回，其他文件沿用最近一层目录的写法。 */
  地址(名称) {
    let 已知 = this.#地址.get(名称)
    if (已知 !== undefined) return 已知
    let 段 = 名称.split('/')
    let 数量 = 段.length - 1
    while (this.#目录.has(段.slice(0, 数量).join('/')) === false) 数量--
    let 其余 = 段.slice(数量).map(encodeURIComponent)
    if (数量 === 0 && this.#有盘符 === true) 其余[0] += '%3A'
    return [this.#目录.get(段.slice(0, 数量).join('/')), ...其余].join('/')
  }

  打开(名称, uri, 文档) {
    this.#地址.set(名称, uri)
    this.文档.set(名称, 文档)
  }

  附加(名称, 文本) {
    this.#附加.set(名称, 文本)
  }

  删除(名称) {
    this.文档.delete(名称)
    this.#附加.delete(名称)
  }

  /** 编辑器里的内容优先于磁盘；文件不存在时为 null。 */
  async 文本(名称) {
    return this.文档.get(名称)?.getText() ?? this.#附加.get(名称) ?? (await this.读取文件(this.地址(名称)))
  }

  /** 源码及其直接或间接引入的全部文件。 */
  async 项目(名称) {
    let source = await this.文本(名称)
    if (source === null) return null
    let files = {}
    let 待读 = 引入列表(source).map((项) => 引入名称(名称, 项.路径))
    let 已读 = new Set([名称])
    while (待读.length > 0) {
      let 当前 = 待读.pop()
      if (当前 === null || 已读.has(当前)) continue
      已读.add(当前)
      let 文本 = await this.文本(当前)
      if (文本 === null) continue
      files[当前] = 文本
      待读.push(...引入列表(文本).map((项) => 引入名称(当前, 项.路径)))
    }
    return { source, file: 名称, files }
  }
}

/** 源码里的 include。行列从 0 开始，范围包括引号。 */
export function 引入列表(源码) {
  if (源码.includes('include') === false) return []
  let 结果 = []
  let 行首 = 行首偏移(源码)
  let 在引入后 = false
  for (let { 起, 止, 类型 } of 扫描(源码)) {
    if (类型 === 'comment') continue
    let 文本 = 源码.slice(起, 止)
    if (类型 === 'string' && 在引入后 === true) {
      let 行 = 行首.findLastIndex((偏移) => 偏移 <= 起)
      let 路径 = 文本.startsWith('@')
        ? 文本.slice(2, -1).replaceAll('""', '"')
        : 文本.slice(1, -1).replaceAll('\\\\', '\\')
      结果.push({ 路径, 行, 起: 起 - 行首[行], 止: 止 - 行首[行] })
      在引入后 = false
      continue
    }
    // include 只能写在文件开头。
    if (文本 !== 'include') break
    在引入后 = true
  }
  return 结果
}

/** include 指向的文件名称；指向根目录之外时为 null。 */
export function 引入名称(来源, 路径) {
  let 绝对 = /^(?:[a-z]:)?[\\/]/i.test(路径)
  let 段列表 = 绝对 ? [] : 来源.split('/').slice(0, -1)
  let 规范 = 绝对 ? 路径.replace(/^([a-z]):/i, (_, 盘) => 盘.toLowerCase()).replace(/^[\\/]+/, '') : 路径
  for (let 段 of 规范.split(/[\\/]/)) {
    if (段 === '' || 段 === '.') continue
    if (段 !== '..') 段列表.push(段)
    else if (段列表.pop() === undefined) return null
  }
  return 段列表.join('/')
}
