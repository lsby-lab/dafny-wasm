import { execFile } from 'node:child_process'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { 包目录, 发布标签, 归档名, 检查运行时, 计算输入摘要, 运行时目录 } from './runtime-files.mjs'

let 发布地址 = process.env.DAFNY_WASM_RUNTIME_URL ?? 'https://github.com/lsby-lab/dafny-wasm/releases/download/'
let 暂存目录 = new URL('.build/fetch/', 包目录)

async function 下载(地址, 标签) {
  let 最后错误
  for (let 尝试 = 0; 尝试 < 5; 尝试++) {
    let 响应
    try {
      响应 = await fetch(地址, { signal: AbortSignal.timeout(300000) })
      if (响应.ok) return Buffer.from(await 响应.arrayBuffer())
      最后错误 = new Error(地址 + ': HTTP ' + 响应.status)
    } catch (错误) {
      最后错误 = 错误
    }
    if (响应?.status === 404) {
      throw new Error(
        'No prebuilt Dafny runtime for these sources (' +
          标签 +
          '). Push the branch and wait for the Runtime workflow, or run pnpm runtime:build.',
      )
    }
    if (响应 !== undefined && 响应.status !== 429 && 响应.status >= 400 && 响应.status < 500) throw 最后错误
    await new Promise((继续) => setTimeout(继续, 1000 * (尝试 + 1)))
  }
  throw 最后错误
}

async function 获取运行时(输入摘要) {
  let 标签 = 发布标签(输入摘要)
  let 归档 = await 下载(new URL(标签 + '/' + 归档名, 发布地址), 标签)
  await rm(暂存目录, { recursive: true, force: true })
  await mkdir(暂存目录, { recursive: true })
  await writeFile(new URL(归档名, 暂存目录), 归档)
  // 用相对路径解压，Windows 上的 GNU tar 会把盘符当成远程主机。
  await promisify(execFile)('tar', ['-xzf', 归档名], { cwd: fileURLToPath(暂存目录) })
  let 新目录 = new URL('runtime/', 暂存目录)
  let 问题 = await 检查运行时(新目录, 输入摘要)
  if (问题 !== null) throw new Error('Downloaded runtime is invalid. ' + 问题)
  await rm(运行时目录, { recursive: true, force: true })
  await rename(新目录, 运行时目录)
  await rm(暂存目录, { recursive: true, force: true })
}

let 输入摘要 = await 计算输入摘要()
if (process.argv.includes('--tag')) {
  console.log(发布标签(输入摘要))
} else {
  let 问题 = await 检查运行时(运行时目录, 输入摘要)
  if (问题 !== null && process.argv.includes('--check')) throw new Error(问题 + ' Run pnpm runtime:fetch.')
  if (问题 !== null) await 获取运行时(输入摘要)
  console.log('Dafny runtime ready: ' + 发布标签(输入摘要))
}
