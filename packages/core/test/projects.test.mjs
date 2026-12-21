import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createVerifier } from '../src/node.js'

let 项目 = {
  file: 'src/Main.dfy',
  files: {
    'src/Lib/Half.dfy':
      'include "../../Base.dfy"\nmethod Half(x: int) returns (r: int)\n  requires Even(x)\n{ r := x / 2; }\n',
    'Base.dfy': 'predicate Even(x: int) { x % 2 == 0 }\n',
    'Unused.dfy': 'this is not Dafny',
  },
}
let 源码 = `include "Lib/Half.dfy"
method Use(x: int) returns (r: int) {
  r := Half(x);
}
function At(s: seq<int>, i: int): int {
  s[i]
}
method Main() { assert 1 + 1 == 2; }
`
let 错误 = ({ diagnostics }) => diagnostics.filter(({ severity }) => severity === 'error')
let 验证器
before(async () => {
  验证器 = await createVerifier({ backend: 'wasm' })
})
after(() => 验证器.dispose())

test('failures name the contract in the included file and suggest fixes', async () => {
  let 结果 = await 验证器.verify(源码, 项目)
  assert.equal(结果.stage, 'verification')
  let [调用, 下标] = 错误(结果)
  assert.equal(调用.file, undefined)
  assert.equal(调用.line, 3)
  assert.equal(调用.related[0].file, 'src/Lib/Half.dfy')
  assert.equal(调用.related[0].range.line, 3)
  assert.equal(下标.condition, '0 <= i < |s|')
  assert.equal(下标.fixes[0].title, 'Add `requires 0 <= i < |s|` to At')

  let { line, column, text } = 下标.fixes[0]
  let 行 = 源码.split('\n')
  行[line - 1] = 行[line - 1].slice(0, column - 1) + text + 行[line - 1].slice(column - 1)
  assert.equal(错误(await 验证器.verify(行.join('\n'), 项目)).length, 1)
  assert.deepEqual(
    结果.declarations.map(({ name, outcome }) => [name, outcome]),
    [
      ['Use', 'failed'],
      ['At', 'failed'],
      ['Main', 'verified'],
    ],
  )
})

test('symbols, completions and compilation see included files', async () => {
  let { symbols, resolved } = await 验证器.symbols(源码, 项目)
  assert.equal(resolved, true)
  let 半 = symbols.find(({ range }) => range.line === 3 && range.column === 8)
  assert.deepEqual(半.definition, { line: 2, column: 8, endLine: 2, endColumn: 12, file: 'src/Lib/Half.dfy' })
  let { items } = await 验证器.completions(源码, { line: 3, column: 8 }, 项目)
  assert.ok(items.some(({ name }) => name === 'Even'))
  assert.equal((await 验证器.compileToJs(源码, 项目)).ok, true)
})

test('broken and missing included files are reported and can be worked around', async () => {
  let 坏 = { ...项目, files: { 'src/Lib/Half.dfy': 项目.files['src/Lib/Half.dfy'] + 'method Bad(' } }
  let 结果 = await 验证器.symbols(源码, { ...坏, recover: true })
  assert.equal(结果.stage !== 'parse' && 结果.recovered, true)
  assert.ok(错误(结果).some(({ file }) => file === 'src/Lib/Half.dfy'))
  assert.ok(错误(结果).some(({ message }) => /Base\.dfy not found/.test(message)))
  assert.ok(结果.symbols.some(({ description }) => description?.startsWith('method Half')))
})

test('file names must stay inside the project', async () => {
  for (let file of ['../Main.dfy', '/Main.dfy', 'a//b.dfy', 'C:\\Main.dfy', '']) {
    await assert.rejects(验证器.verify('', { file }), RangeError)
  }
})
