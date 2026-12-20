import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVerifier } from '@lsby/dafny-wasm'
import { 正确程序, 错误程序 } from './programs.mjs'

test('Node verifies loop invariants and locates a failed precondition', { timeout: 60000 }, async () => {
  let 原路径 = process.env.PATH
  let 验证器
  try {
    process.env.PATH = ''
    await assert.rejects(createVerifier({ backend: 'native' }), /not installed/)
    验证器 = await createVerifier()
  } finally {
    if (原路径 === undefined) delete process.env.PATH
    else process.env.PATH = 原路径
  }
  try {
    let [正确, 错误, 语法错误] = await Promise.all([
      验证器.verify(正确程序),
      验证器.verify(错误程序, { timeLimitSeconds: 10, counterexamples: true }),
      验证器.verify('method Broken( {'),
    ])
    assert.equal(正确.verified, true)
    assert.equal(正确.stage, 'verification')
    assert.ok(正确.smtExchangeCount > 0)
    assert.equal(错误.verified, false)
    assert.equal(错误.stage, 'verification')
    assert.ok(错误.smtExchangeCount > 0)
    assert.ok(错误.diagnostics.some(({ severity, line, message }) =>
      severity === 'error' && line === 5 && message.includes('precondition')))
    assert.equal(语法错误.verified, false)
    assert.equal(语法错误.stage, 'parse')
  } finally {
    验证器.dispose()
  }
  await assert.rejects(验证器.verify(正确程序), /disposed/)
})
