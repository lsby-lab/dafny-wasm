import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { 位置, 启动客户端 } from './lsp-client.mjs'

let 树 = `include "../Base.dfy"
datatype Tree = Leaf | Node(left: Tree, right: Tree)
function Size(t: Tree): nat {
  if t.Leaf? then One() else Size(t.left) + Size(t.right)
}
method Need(x: int)
  requires x > 5
{}
`
let 主 = `include "Lib/Tree.dfy"
/* 说明 😀 /* 嵌套 */ */
method Use(t: Tree) returns (n: nat)
{
  var s := "😀"; n := Size(t);
}
method Div(a: int, b: int) returns (r: int)
{
  r := a / b;
}
`
let 目录
let 主地址
let 树地址
let 客户端

before(async () => {
  目录 = await mkdtemp(join(tmpdir(), 'dafny 语言-'))
  await mkdir(join(目录, 'Lib'))
  await writeFile(join(目录, 'Base.dfy'), 'function One(): nat { 1 }\n')
  await writeFile(join(目录, 'Lib', 'Tree.dfy'), 树)
  await writeFile(join(目录, 'Main.dfy'), 主)
  主地址 = pathToFileURL(join(目录, 'Main.dfy')).href
  树地址 = pathToFileURL(join(目录, 'Lib', 'Tree.dfy')).href
  客户端 = await 启动客户端(pathToFileURL(目录).href, {
    capabilities: { textDocument: { publishDiagnostics: { relatedInformation: true } } },
    initializationOptions: { counterexamples: true },
  })
  await 客户端.打开(主地址, 主)
})
after(async () => {
  await 客户端.关闭()
  assert.deepEqual(客户端.日志, [])
  await rm(目录, { recursive: true })
})

let 错误列表 = (uri) => (客户端.诊断表.get(uri) ?? []).filter(({ severity }) => severity === 1)

test('verification reports diagnostics, counterexamples, lenses and quick fixes', async () => {
  let { declarations } = await 客户端.等待状态(主地址, 'verified')
  assert.deepEqual(
    declarations.map(({ name, outcome }) => [name, outcome]),
    [
      ['Use', 'verified'],
      ['Div', 'failed'],
    ],
  )
  let [错误, ...其余] = 错误列表(主地址)
  assert.deepEqual(其余, [])
  assert.match(错误.message, /^possible division by zero\nCould not prove: b != 0\nCounterexample: .*0 == b/)
  assert.deepEqual(错误.range.start, 位置(主, '/ b', 0))

  let 透镜 = await 客户端.请求('textDocument/codeLens', 主地址)
  assert.match(透镜[0].command.title, /^✓ Verified · \d+\.\d s$/)
  assert.match(透镜[1].command.title, /^✗ Not proved/)
  assert.deepEqual(透镜[1].range.start, 位置(主, 'Div'))

  let 操作 = await 客户端.请求('textDocument/codeAction', 主地址, { range: 错误.range, context: { diagnostics: [] } })
  assert.deepEqual(
    操作.map(({ title }) => title),
    ['Add `requires b != 0` to Div', 'Insert `assert b != 0;`'],
  )
  let [修改] = 操作[0].edit.changes[主地址]
  assert.equal(修改.newText, '\n  requires b != 0')
  await 客户端.修改(主地址, [{ range: 修改.range, text: 修改.newText }])
  assert.equal((await 客户端.等待状态(主地址, 'verified')).declarations[1].outcome, 'verified')
  assert.deepEqual(错误列表(主地址), [])
})

test('hover, definition and references work across files', async () => {
  let 悬停 = await 客户端.请求('textDocument/hover', 主地址, { position: 位置(主, 'Size(t)', 1) })
  assert.match(悬停.contents.value, /function Size\(t: Tree\): nat/)
  // 前面的 emoji 占两个 UTF-16 码元。
  assert.deepEqual(悬停.range.start, 位置(主, 'Size(t)'))
  let 定义 = await 客户端.请求('textDocument/definition', 主地址, { position: 位置(主, 'Size(t)', 1) })
  assert.deepEqual(定义, [{ uri: 树地址, range: { start: 位置(树, 'Size'), end: 位置(树, 'Size', 4) } }])
  let 引入 = await 客户端.请求('textDocument/definition', 主地址, { position: { line: 0, character: 12 } })
  assert.equal(引入[0].uri, 树地址)

  let 引用 = await 客户端.请求('textDocument/references', 主地址, {
    position: 位置(主, 'Size(t)', 1),
    context: { includeDeclaration: true },
  })
  assert.deepEqual(引用.map(({ uri }) => uri === 树地址).sort(), [false, true, true, true])
  let 高亮 = await 客户端.请求('textDocument/documentHighlight', 主地址, { position: 位置(主, 't: Tree') })
  assert.equal(高亮.length, 2)
})

test('semantic tokens cover names, literals and nested comments', async () => {
  let 源码 = 主
  let { data } = await 客户端.请求('textDocument/semanticTokens/full', 主地址)
  let 类型 = 客户端.capabilities.semanticTokensProvider.legend.tokenTypes
  let 找到 = new Map()
  let [行, 列] = [0, 0]
  for (let 索引 = 0; 索引 < data.length; 索引 += 5) {
    列 = data[索引] === 0 ? 列 + data[索引 + 1] : data[索引 + 1]
    行 += data[索引]
    // 前一个测试在第 7 行后插入了一行。
    let 文本 = 源码.split('\n')[行 > 6 ? 行 - 1 : 行].slice(列, 列 + data[索引 + 2])
    if (找到.has(文本) === false) 找到.set(文本, 类型[data[索引 + 3]])
  }
  assert.equal(找到.get('/* 说明 😀 /* 嵌套 */ */'), 'comment')
  assert.equal(找到.get('"😀"'), 'string')
  assert.equal(找到.get('method'), 'keyword')
  assert.equal(找到.get('Tree'), 'enum')
  assert.equal(找到.get('Size'), 'function')
  assert.equal(找到.get('Use'), 'method')
  assert.equal(找到.get('t'), 'variable')
  assert.equal(找到.get('nat'), 'type')
})

test('incomplete code still completes, and related contracts point into other files', async () => {
  let 半截 = 主.replace('n := Size(t);', 'n := t.le')
  await 客户端.修改(主地址, [{ text: 半截 }])
  let 列表 = await 客户端.请求('textDocument/completion', 主地址, { position: 位置(半截, 't.le', 4) })
  let 项 = 列表.find(({ label }) => label === 'left')
  assert.equal(项.detail, 'const Tree.left: Tree')
  assert.deepEqual(项.textEdit.range, { start: 位置(半截, 't.le', 2), end: 位置(半截, 't.le', 4) })
  await 客户端.等待状态(主地址, 'invalid')
  assert.ok(错误列表(主地址).length > 0)

  await 客户端.修改(主地址, [{ text: 'include "Lib/Tree.dfy"\nmethod Go(x: int) { Need(x); }\n' }])
  await 客户端.等待状态(主地址, 'verified')
  let [错误] = 错误列表(主地址)
  assert.equal(错误.relatedInformation[0].location.uri, 树地址)
  assert.equal(错误.relatedInformation[0].location.range.start.line, 位置(树, 'x > 5').line)
})

test('changing an included file checks the documents that include it', async () => {
  await 客户端.打开(树地址, 树.replace('x > 5', 'true'))
  await 客户端.修改(主地址, [{ text: 'include "Lib/Tree.dfy"\nmethod Go(x: int) { Need(x); }\n\n' }])
  await 客户端.等待状态(主地址, 'verified')
  assert.deepEqual(错误列表(主地址), [])
  let 已有 = 客户端.状态列表.length
  await 客户端.修改(树地址, [{ text: 树.replace('requires x > 5', 'requires x >') }])
  await 客户端.等待状态(树地址, 'invalid')
  while (客户端.状态列表.slice(已有).some(({ uri, status }) => uri === 主地址 && status === 'invalid') === false) {
    await new Promise((完成) => setTimeout(完成, 20))
  }
  assert.ok(错误列表(树地址).length > 0)
  assert.deepEqual(错误列表(主地址), [])
})

test('verification on request can be cancelled', async () => {
  let 地址 = pathToFileURL(join(目录, 'Slow.dfy')).href
  // 非线性算术，求解器要到时限才会放弃。
  await 客户端.打开(
    地址,
    'lemma Slow(a: int, b: int, c: int)\n  requires a > 2 && b > 2 && c > 2\n  ensures a*a*a + b*b*b != c*c*c\n{}\n',
  )
  let 请求 = 客户端.请求('dafny/verify', 地址)
  await 客户端.等待状态(地址, 'verifying')
  await 客户端.通知服务器('dafny/cancelVerification', { textDocument: { uri: 地址 } })
  assert.equal(await 请求, null)
  await 客户端.修改(地址, [{ text: 'method M() ensures false {}\n' }])
  let 结果 = await 客户端.请求('dafny/verify', 地址)
  assert.equal(结果.verified, false)
  assert.equal(结果.declarations[0].outcome, 'failed')
})

test('programs compile, and unknown documents are rejected', async () => {
  let 地址 = pathToFileURL(join(目录, 'Run.dfy')).href
  await 客户端.打开(地址, 'include "Base.dfy"\nmethod Main() { print 1; }\n')
  let 结果 = await 客户端.请求('dafny/compile', 地址)
  assert.equal(结果.hasMain, true)
  assert.match(结果.javascript, /Main/)
  await assert.rejects(客户端.请求('dafny/compile', 地址.replace('Run', 'No')), { code: -32602 })
  await 客户端.修改(地址, [{ text: 'method Main() { x := 1; }' }])
  await assert.rejects(客户端.请求('dafny/compile', 地址), { code: -32803, message: /line 1: unresolved identifier/ })
})
