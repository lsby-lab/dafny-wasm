import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const distDir = fileURLToPath(new URL('./dist/', import.meta.url))

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8'
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) return 'text/javascript; charset=utf-8'
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8'
  if (filePath.endsWith('.wasm')) return 'application/wasm'
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8'
  if (filePath.endsWith('.ttf')) return 'font/ttf'
  return 'application/octet-stream'
}

const server = createServer(async (req, res) => {
  const reqPath = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '')
  const target = path.resolve(distDir, rel)
  if (!target.startsWith(distDir)) {
    res.writeHead(403).end()
    return
  }
  try {
    const info = await stat(target)
    if (!info.isFile()) {
      res.writeHead(404).end()
      return
    }
    const data = await readFile(target)
    res.writeHead(200, {
      'Content-Type': contentType(target),
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    })
    res.end(data)
  } catch {
    res.writeHead(404).end()
  }
})

await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})

const address = server.address()
const origin = `http://127.0.0.1:${address.port}`
let browser

try {
  browser = await chromium.launch({ executablePath: process.env.DAFNY_CHROMIUM_PATH })
  const page = await browser.newPage()
  const pageErrors = []
  // 切换文件时 Monaco 会取消自己的定时器，并把取消当作未处理的错误抛出。
  page.on('pageerror', (err) => err.message !== 'Canceled' && pageErrors.push(err.message))

  await page.goto(origin)

  await page.waitForFunction(
    () => {
      const pill = document.querySelector('#status-pill')
      return pill?.textContent === '验证通过'
    },
    null,
    { timeout: 90000 },
  )

  await page.click('#run-btn')
  await page.waitForFunction(
    () => {
      const pill = document.querySelector('#status-pill')
      return pill?.textContent === '编译运行完成'
    },
    null,
    { timeout: 60000 },
  )

  const outputText = await page.textContent('#panel-output')
  assert.ok(outputText?.includes('SumTo(10) = 55'), 'Missing SumTo(10) output')
  assert.ok(outputText?.includes('SumTo(100) = 5050'), 'Missing SumTo(100) output')

  await page.selectOption('#example-select', 'counterexample')
  await page.waitForFunction(
    () => {
      const pill = document.querySelector('#status-pill')
      return pill?.textContent === '验证失败'
    },
    null,
    { timeout: 60000 },
  )

  const diagText = await page.textContent('#panel-diagnostics')
  assert.ok(diagText?.includes('反例状态'), 'Expected counterexample section in diagnostics')

  // 多文件：跳转到被引入的文件，语义着色和验证状态来自语言服务器。
  await page.selectOption('#example-select', 'multi-file')
  await page.waitForFunction(() => document.querySelector('#status-pill')?.textContent === '验证通过', null, {
    timeout: 60000,
  })
  await page.waitForSelector('.codelens-decoration:has-text("Verified")')
  await page.click('#run-btn')
  await page.waitForFunction(() => document.querySelector('#panel-output')?.textContent.includes('Size = 2'), null, {
    timeout: 60000,
  })
  await page.hover('.view-line span:text-is("Insert")')
  await page.waitForSelector('.monaco-hover:has-text("function Insert(t: Tree, x: int)")')
  await page.click('.view-line span:text-is("Insert")')
  await page.keyboard.press('F12')
  await page.waitForSelector('.file-tab.active:has-text("Lib/Tree.dfy")')

  // 半截代码的补全。
  await page.click('.file-tab:has-text("Main.dfy")')
  await page.click('.view-line:has-text("assert")')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('print t.')
  await page.waitForSelector('.suggest-widget.visible .monaco-list-row:has-text("left")')

  assert.deepEqual(pageErrors, [])
  console.log('Playground E2E passed.')
} finally {
  await browser?.close()
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
}
