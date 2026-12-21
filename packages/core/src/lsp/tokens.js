/** 语义标记的图例；顺序即编号。 */
export let 标记类型 = [
  'namespace',
  'type',
  'class',
  'enum',
  'interface',
  'typeParameter',
  'variable',
  'property',
  'enumMember',
  'function',
  'method',
  'keyword',
  'comment',
  'string',
  'number',
]

/** Dafny 的符号种类对应的标记类型；没有列出的种类不着色。 */
let 符号标记 = {
  Module: 'namespace',
  Namespace: 'namespace',
  Package: 'namespace',
  Class: 'class',
  Struct: 'type',
  Enum: 'enum',
  Interface: 'interface',
  TypeParameter: 'typeParameter',
  Variable: 'variable',
  Constant: 'property',
  Field: 'property',
  Property: 'property',
  EnumMember: 'enumMember',
  Constructor: 'method',
  Function: 'function',
  Method: 'method',
}

let 关键字 = new Set(
  (
    'abstract allocated as assert assume break by calc case class codatatype const constructor continue datatype ' +
    'decreases else ensures exists expect export extends false for forall fresh function ghost if import in include ' +
    'invariant is iterator label lemma least greatest copredicate colemma match method modifies modify module new ' +
    'newtype null old opaque opened predicate print provides reads refines requires return returns reveal reveals ' +
    'static then this trait true twostate type unchanged var while witness yield yields'
  ).split(' '),
)
let 内置类型 = /^(?:int|nat|real|bool|char|string|ORDINAL|object\??|array\d*\??|i?set|multiset|seq|i?map|bv\d+)$/

let 词法 = new RegExp(
  [
    /(?<行注释>\/\/[^\n]*)/,
    /(?<块注释>\/\*)/,
    /(?<字符串>@"(?:[^"]|"")*"?|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\(?:u[0-9a-fA-F]{4}|U\{[0-9a-fA-F_]+\}|.))')/u,
    /(?<数字>0x[0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?)/,
    /(?<名称>[A-Za-z_][\w'?]*)/,
  ]
    .map(({ source }) => source)
    .join('|'),
  'gu',
)

/** 按顺序给出源码里的注释、字符串、数字和名称。 */
export function* 扫描(源码) {
  let 匹配器 = new RegExp(词法)
  for (let 匹配 = 匹配器.exec(源码); 匹配 !== null; 匹配 = 匹配器.exec(源码)) {
    let { 行注释, 块注释, 字符串, 数字 } = 匹配.groups
    let 起 = 匹配.index
    let 类型 = 'name'
    if (行注释 !== undefined) 类型 = 'comment'
    if (字符串 !== undefined) 类型 = 'string'
    if (数字 !== undefined) 类型 = 'number'
    if (块注释 !== undefined) {
      类型 = 'comment'
      匹配器.lastIndex = 块注释结尾(源码, 起)
    }
    yield { 起, 止: 匹配器.lastIndex, 类型 }
  }
}

/** Dafny 的块注释可以嵌套；没有写完的注释延伸到文件末尾。 */
function 块注释结尾(源码, 起) {
  let 边界 = /\/\*|\*\//g
  边界.lastIndex = 起
  let 深度 = 0
  for (let 匹配 = 边界.exec(源码); 匹配 !== null; 匹配 = 边界.exec(源码)) {
    深度 += 匹配[0] === '/*' ? 1 : -1
    if (深度 === 0) return 边界.lastIndex
  }
  return 源码.length
}

/** 每行开头在源码中的偏移。 */
export function 行首偏移(源码) {
  let 结果 = [0]
  for (let 索引 = 源码.indexOf('\n'); 索引 >= 0; 索引 = 源码.indexOf('\n', 索引 + 1)) 结果.push(索引 + 1)
  return 结果
}

/** 合并词法与符号，得到按位置排序、互不重叠、不跨行的标记。行列从 0 开始。 */
export function 语义标记(源码, 符号列表) {
  let 行首 = 行首偏移(源码)
  let 符号表 = new Map()
  for (let { range, kind } of 符号列表) 符号表.set(range.line - 1 + ':' + (range.column - 1), kind)

  let 结果 = []
  let 行 = 0
  for (let { 起, 止, 类型 } of 扫描(源码)) {
    while (行 + 1 < 行首.length && 行首[行 + 1] <= 起) 行 += 1
    let 标记 = 类型
    if (类型 === 'name') {
      let 名称 = 源码.slice(起, 止)
      标记 = 内置类型.test(名称) ? 'type' : 符号标记[符号表.get(行 + ':' + (起 - 行首[行]))]
      if (标记 === undefined && 关键字.has(名称)) 标记 = 'keyword'
      if (标记 === undefined) continue
    }
    for (let 当前行 = 行; 当前行 < 行首.length && 行首[当前行] < 止; 当前行 += 1) {
      let 段起 = Math.max(起, 行首[当前行])
      let 段止 = Math.min(止, (行首[当前行 + 1] ?? 源码.length + 1) - 1)
      if (源码[段止 - 1] === '\r') 段止 -= 1
      if (段止 > 段起) 结果.push({ 行: 当前行, 列: 段起 - 行首[当前行], 长度: 段止 - 段起, 类型: 标记 })
    }
  }
  return 结果
}
