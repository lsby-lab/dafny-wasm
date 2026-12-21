import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { 正确程序, 错误程序 } from './programs.mjs'

test('Chromium loads the local package and verifies Dafny inside a worker', { timeout: 90000 }, async () => {
  let 根目录 = new URL('../', import.meta.url)
  let 运行时文件 = JSON.parse(await readFile(new URL('runtime/manifest.json', 根目录), 'utf8')).files
  let 可用路径 = new Set([
    '/src/browser.js',
    '/src/session.js',
    '/src/verification-session.js',
    ...Object.keys(运行时文件).map((文件) => '/runtime/' + 文件),
  ])
  let 服务 = createServer(async (请求, 响应) => {
    let 路径 = new URL(请求.url, 'http://localhost').pathname
    响应.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    响应.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    if (路径 === '/') {
      响应.setHeader('Content-Type', 'text/html')
      响应.end('<!doctype html><meta charset="utf-8"><title>Dafny test</title>')
      return
    }
    if (可用路径.has(路径) === false) {
      响应.writeHead(404).end()
      return
    }
    let 类型 = 路径.endsWith('.js')
      ? 'text/javascript'
      : 路径.endsWith('.wasm')
        ? 'application/wasm'
        : 'application/json'
    try {
      let 内容 = await readFile(new URL('.' + 路径, 根目录))
      响应.writeHead(200, { 'Content-Type': 类型 }).end(内容)
    } catch {
      响应.writeHead(404).end()
    }
  })
  await new Promise((完成, 失败) => {
    服务.once('error', 失败)
    服务.listen(0, '127.0.0.1', 完成)
  })
  let 浏览器
  try {
    浏览器 = await chromium.launch({ executablePath: process.env.DAFNY_CHROMIUM_PATH })
    let 页面 = await 浏览器.newPage()
    let 源站 = 'http://127.0.0.1:' + 服务.address().port
    await 页面.route('**/*', (请求) => (new URL(请求.request().url()).origin === 源站 ? 请求.continue() : 请求.abort()))
    await 页面.goto(源站)
    let [正确, 错误] = await 页面.evaluate(
      async (程序) => {
        let { createVerifier } = await import('/src/browser.js')
        let 验证器 = await createVerifier()
        try {
          return await Promise.all(程序.map((源码) => 验证器.verify(源码)))
        } finally {
          验证器.dispose()
        }
      },
      [正确程序, 错误程序],
    )
    assert.equal(正确.verified, true)
    assert.equal(错误.verified, false)
    assert.ok(正确.smtExchangeCount > 0)
    assert.ok(错误.smtExchangeCount > 0)
    assert.ok(
      错误.diagnostics.some(
        ({ severity, line, message }) => severity === 'error' && line === 5 && message.includes('precondition'),
      ),
    )
  } finally {
    await 浏览器?.close()
    await new Promise((完成, 失败) => 服务.close((错误) => (错误 ? 失败(错误) : 完成())))
  }
})
