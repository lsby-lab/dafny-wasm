import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { 列出文件, 包目录, 摘要, 检查运行时, 计算输入摘要, 运行时目录 } from './runtime-files.mjs'

let Dafny提交 = 'a04eea4dab324219e438f94ccc5ff0abcad11d86'
let 构建目录 = new URL('.build/', 包目录)
let Dafny目录 = new URL('dafny/', 构建目录)
let 项目目录 = new URL('dotnet/', 包目录)
let 发布目录 = new URL('publish/', 构建目录)
let 组装目录 = new URL('runtime/', 构建目录)
let dotnet = process.env.DAFNY_WASM_DOTNET ?? 'dotnet'

function 执行(命令, 参数, 目录) {
  return new Promise((完成, 失败) => {
    let 进程 = spawn(命令, 参数, { cwd: fileURLToPath(目录), stdio: 'inherit' })
    进程.on('error', 失败)
    进程.on('exit', (退出码) =>
      退出码 === 0 ? 完成() : 失败(new Error([命令, ...参数].join(' ') + ' exited with code ' + 退出码)),
    )
  })
}

/** 取得固定提交的 Dafny 源码并打上浏览器补丁。标记文件记录补丁摘要，补丁不变时复用已有源码。 */
async function 准备Dafny源码() {
  let 补丁 = new URL('dafny-browser-compat.patch', 项目目录)
  let 标记 = new URL('dafny.stamp', 构建目录)
  let 期望 = Dafny提交 + ' ' + 摘要(await readFile(补丁))
  if ((await readFile(标记, 'utf8').catch(() => null)) === 期望) return
  await rm(标记, { force: true })
  await rm(Dafny目录, { recursive: true, force: true })
  await mkdir(Dafny目录, { recursive: true })
  await 执行('git', ['init', '--quiet'], Dafny目录)
  await 执行('git', ['config', 'core.autocrlf', 'false'], Dafny目录)
  await 执行('git', ['remote', 'add', 'origin', 'https://github.com/dafny-lang/dafny.git'], Dafny目录)
  let 源码 = ['DafnyCore', 'DafnyRuntime'].map((名称) => 'Source/' + 名称)
  await 执行('git', ['sparse-checkout', 'set', ...源码], Dafny目录)
  await 执行('git', ['fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', Dafny提交], Dafny目录)
  await 执行('git', ['checkout', '--quiet', 'FETCH_HEAD'], Dafny目录)
  await 执行('git', ['apply', fileURLToPath(补丁)], Dafny目录)
  await writeFile(标记, 期望)
}

async function 复制(来源, 目标) {
  await mkdir(new URL('.', 目标), { recursive: true })
  await copyFile(来源, 目标)
}

async function 组装运行时(输入摘要) {
  await rm(组装目录, { recursive: true, force: true })
  await mkdir(组装目录, { recursive: true })
  let 框架目录 = new URL('wwwroot/_framework/', 发布目录)
  let 框架文件 = (await 列出文件(框架目录)).filter((文件) => /\.(br|gz)$/.test(文件) === false)
  for (let 文件 of 框架文件) await 复制(new URL(文件, 框架目录), new URL('_framework/' + 文件, 组装目录))

  await 复制(new URL('wwwroot/verification-worker.js', 项目目录), new URL('verification-worker.js', 组装目录))
  await 复制(new URL('web/dafny-browser.js', 项目目录), new URL('dafny-browser.js', 组装目录))
  await build({
    entryPoints: [fileURLToPath(new URL('web/z3-api.js', 项目目录))],
    outfile: fileURLToPath(new URL('z3-api.js', 组装目录)),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    banner: { js: 'var global = globalThis;' },
  })
  let Z3目录 = pathToFileURL(dirname(createRequire(import.meta.url).resolve('z3-solver/build/z3-built.js')) + '/')
  for (let 文件 of ['z3-built.js', 'z3-built.wasm']) await 复制(new URL(文件, Z3目录), new URL('z3/' + 文件, 组装目录))

  let files = {}
  for (let 文件 of await 列出文件(组装目录)) files[文件] = 摘要(await readFile(new URL(文件, 组装目录)))
  let 清单 = { inputs: 输入摘要, dafny: Dafny提交, files }
  await writeFile(new URL('manifest.json', 组装目录), JSON.stringify(清单, null, 2) + '\n')
}

let { stdout: 版本 } = await promisify(execFile)(dotnet, ['--version'], { cwd: fileURLToPath(项目目录) })
console.log('.NET SDK ' + 版本.trim())
let 输入摘要 = await 计算输入摘要()
await 准备Dafny源码()
await rm(发布目录, { recursive: true, force: true })
let 发布参数 = ['publish', '-c', 'Release', '-p:SkipDafnyRuntimeJar=true', '-o', fileURLToPath(发布目录)]
await 执行(dotnet, 发布参数, 项目目录)
await 组装运行时(输入摘要)
await rm(运行时目录, { recursive: true, force: true })
await rename(组装目录, 运行时目录)
let 问题 = await 检查运行时(运行时目录, 输入摘要)
if (问题 !== null) throw new Error(问题)
console.log('Dafny runtime built: ' + 输入摘要)
