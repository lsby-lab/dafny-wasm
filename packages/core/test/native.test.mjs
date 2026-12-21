import assert from 'node:assert/strict'
import { dirname, delimiter } from 'node:path'
import { test } from 'node:test'
import { createVerifier } from '@lsby/dafny-wasm'
import { 正确程序, 错误程序 } from './programs.mjs'

let 原生路径 = process.env.DAFNY_NATIVE_PATH

test(
  'Node prefers installed Dafny and reports native diagnostics',
  {
    timeout: 60000,
    skip: 原生路径 === undefined ? 'Set DAFNY_NATIVE_PATH to an official Dafny executable' : false,
  },
  async () => {
    let 原路径 = process.env.PATH
    let 验证器
    try {
      process.env.PATH = dirname(原生路径) + delimiter + (原路径 ?? '')
      验证器 = await createVerifier()
    } finally {
      if (原路径 === undefined) delete process.env.PATH
      else process.env.PATH = 原路径
    }

    try {
      let [正确, 错误, 语法错误, 解析错误] = await Promise.all([
        验证器.verify(正确程序),
        验证器.verify(错误程序, { timeLimitSeconds: 10, counterexamples: true }),
        验证器.verify('method Broken( {'),
        验证器.verify('method Unresolved() { NoSuchMethod(); }'),
      ])
      assert.equal(正确.verified, true)
      assert.equal(正确.verifiedCount, 1)
      assert.equal(正确.smtExchangeCount, null)
      assert.equal(错误.verified, false)
      assert.equal(错误.stage, 'verification')
      assert.equal(错误.errorCount, 1)
      assert.ok(
        错误.diagnostics.some(
          ({ severity, line, message }) => severity === 'error' && line === 5 && message.includes('precondition'),
        ),
      )
      let 多文件 = await 验证器.verify('include "../Lib.dfy"\nmethod Use() { Need(1); }', {
        file: 'src/Main.dfy',
        files: { 'Lib.dfy': 'method Need(x: int) requires x > 5 {}\nmethod Bad() { var b: bool := 1; }' },
      })
      let [所在错误] = 多文件.diagnostics.filter(({ severity }) => severity === 'error')
      assert.equal(所在错误.file, 'Lib.dfy')
      assert.equal(所在错误.line, 2)
      assert.equal(语法错误.stage, 'parse')
      assert.equal(解析错误.stage, 'resolution')
    } finally {
      验证器.dispose()
    }
    await assert.rejects(验证器.verify(正确程序), /disposed/)
  },
)
