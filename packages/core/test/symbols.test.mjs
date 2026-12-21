import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createVerifier } from '../src/node.js'

let 程序 = `datatype Tree = Leaf | Node(left: Tree, right: Tree)
function Size(t: Tree): nat {
  match t
  case Leaf => 0
  case Node(l, r) => Size(l) + 1 + Size(r)
}
method Use(t: Tree) returns (n: nat)
  ensures n == Size(t)
{
  var total := Size(t);
  n := total;
}
`
let 验证器
before(async () => {
  验证器 = await createVerifier({ backend: 'wasm' })
})
after(() => 验证器.dispose())

function 查找(结果, line, column) {
  return 结果.symbols.find(({ range }) => range.line === line && range.column <= column && column < range.endColumn)
}

test('symbols report exact ranges, descriptions and definitions', async () => {
  let 结果 = await 验证器.symbols(程序)
  assert.equal(结果.resolved, true)
  assert.deepEqual(查找(结果, 10, 16), {
    range: { line: 10, column: 16, endLine: 10, endColumn: 20 },
    kind: 'Function',
    description: 'function Size(t: Tree): nat',
    definition: { line: 2, column: 10, endLine: 2, endColumn: 14 },
    isDefinition: false,
  })
  assert.equal(查找(结果, 11, 8).definition.line, 10)
  assert.equal(查找(结果, 2, 25).definition, null)
})

test('symbols cover pattern variables at their declaration', async () => {
  let 声明 = 查找(await 验证器.symbols(程序), 5, 13)
  assert.equal(声明.description, 'l: Tree')
  assert.equal(声明.isDefinition, true)
})

test('symbols survive type errors and report the exact error range', async () => {
  let 结果 = await 验证器.symbols(程序.replace('n := total;', 'n := total;\n  var flag: bool := total;'))
  assert.equal(结果.resolved, false)
  assert.equal(结果.stage, 'resolution')
  assert.equal(查找(结果, 10, 16).kind, 'Function')
  let [错误] = 结果.diagnostics.filter(({ severity }) => severity === 'error')
  assert.equal(错误.line, 12)
  assert.equal(错误.end.line, 12)
  assert.ok(错误.end.column > 错误.column)
})

test('symbols are empty after a syntax error and the session stays usable', async () => {
  let 结果 = await 验证器.symbols(程序.replace('n := total;', 'n := total.'))
  assert.equal(结果.stage, 'parse')
  assert.deepEqual(结果.symbols, [])
  assert.equal((await 验证器.verify(程序)).verified, true)
})
