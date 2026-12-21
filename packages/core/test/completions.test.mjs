import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createVerifier } from '../src/node.js'

let 程序 = `module Api {
  datatype Tree = Leaf | Node(left: Tree, right: Tree) {
    static function Make(): Tree { Leaf }
  }
  function Size(t: Tree): nat {
    match t
    case Leaf => 0
    case Node(l, r) => Size(l) + 1 + Size(r)
  }
}
module Use {
  import A = Api
  method Count(t: A.Tree, m: map<int, A.Tree>) returns (n: nat)
  {
    var size := A.Size(t);
    //HERE
    n := size;
    var later := 1;
  }
}
`
let 验证器
before(async () => {
  验证器 = await createVerifier({ backend: 'wasm' })
})
after(() => 验证器.dispose())

/** 把标记换成代码，在代码中的 § 处补全，返回名称到种类的表。 */
async function 补全(标记, 代码) {
  let [之前, 之后] = 程序.replace(标记, 代码).split('§')
  let 行列表 = 之前.split('\n')
  let 位置 = { line: 行列表.length, column: 行列表.at(-1).length + 1 }
  let 结果 = await 验证器.completions(之前 + 之后, 位置)
  assert.equal(结果.stage, 'completed')
  return new Map(结果.items.map(({ name, kind }) => [name, kind]))
}

test('completions list members after a dot', async () => {
  assert.deepEqual([...(await 补全('//HERE', 'var x := t.§'))].sort(), [
    ['Leaf?', 'field'],
    ['Node?', 'field'],
    ['left', 'field'],
    ['right', 'field'],
  ])
  assert.ok((await 补全('//HERE', 't.§')).has('left'))
  assert.ok((await 补全('//HERE', 'var x := m[0].left.ri§;')).has('right'))
  assert.deepEqual([...(await 补全('//HERE', 'var x := m.§')).keys()].sort(), ['Items', 'Keys', 'Values'])
})

test('completions list the contents of modules and types', async () => {
  let 模块 = await 补全('//HERE', 'var x := A.§')
  assert.equal(模块.get('Tree'), 'type')
  assert.equal(模块.get('Size'), 'function')
  assert.equal(模块.get('Node'), 'constructor')
  assert.deepEqual([...(await 补全('//HERE', 'var x := A.Tree.§')).keys()].sort(), ['Leaf', 'Make', 'Node'])
  assert.ok((await 补全('returns (n: nat)', 'returns (n: nat, u: A.§')).has('Tree'))
})

test('completions list the names in scope', async () => {
  let 名称 = await 补全('//HERE', 'assert forall i :: 0 <= i < §')
  for (let 变量 of ['i', 'size', 'n', 't', 'm']) assert.equal(名称.get(变量), 'variable', 变量)
  assert.equal(名称.get('Count'), 'method')
  assert.equal(名称.get('A'), 'module')
  assert.equal(名称.get('int'), 'type')
  assert.equal(名称.get('assert'), 'keyword')
  assert.equal(名称.has('later'), false)
  assert.equal(名称.has('Size'), false)
  let 分支 = await 补全('Size(l) + 1 + Size(r)', 'Size(§')
  assert.equal(分支.get('l'), 'variable')
  assert.equal(分支.get('r'), 'variable')
})

test('completions are empty in comments and literals', async () => {
  assert.equal((await 补全('//HERE', '// t.§')).size, 0)
  assert.equal((await 补全('//HERE', 'var x := "t.§"')).size, 0)
  assert.equal((await 补全('//HERE', 'var x := 12§;')).size, 0)
})

test('completions reject positions outside the source', async () => {
  await assert.rejects(验证器.completions('method M() {}', { line: 2, column: 1 }), RangeError)
  await assert.rejects(验证器.completions('method M() {}', { line: 1, column: 15 }), RangeError)
})
