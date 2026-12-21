import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export let 包目录 = new URL('../', import.meta.url)
export let 运行时目录 = new URL('runtime/', 包目录)
export let 归档名 = 'dafny-runtime.tar.gz'

export function 摘要(数据) {
  return createHash('sha256').update(数据).digest('hex')
}

/** 列出目录下所有文件相对该目录的路径，统一使用正斜杠。 */
export async function 列出文件(目录) {
  let 根 = fileURLToPath(目录)
  let 条目 = await readdir(根, { recursive: true, withFileTypes: true })
  return 条目
    .filter((项) => 项.isFile())
    .map((项) => relative(根, join(项.parentPath, 项.name)).replaceAll('\\', '/'))
    .sort()
}

/** 决定运行时内容的全部输入的摘要。相同的源码得到相同的摘要，换行符不影响结果。 */
export async function 计算输入摘要() {
  let 忽略 = /^(bin|obj)\//
  let 源码 = (await 列出文件(new URL('dotnet/', 包目录))).filter((文件) => 忽略.test(文件) === false)
  let 文件列表 = [
    ...源码.map((文件) => 'dotnet/' + 文件),
    'src/z3-eval.js',
    'src/z3-solvers.js',
    'tools/build-runtime.mjs',
  ]
  let 内容 = await Promise.all(
    文件列表.map(async (文件) => {
      let 文本 = await readFile(new URL(文件, 包目录), 'utf8')
      return [文件, 摘要(文本.replaceAll('\r\n', '\n'))]
    }),
  )
  let { dependencies, devDependencies } = JSON.parse(await readFile(new URL('package.json', 包目录), 'utf8'))
  return 摘要(JSON.stringify([内容, dependencies['z3-solver'], devDependencies.esbuild]))
}

export function 发布标签(输入摘要) {
  return 'runtime-' + 输入摘要.slice(0, 16)
}

/** 确认运行时目录与清单逐字节一致，并且来自当前源码。返回问题说明，没有问题时返回 null。 */
export async function 检查运行时(目录, 输入摘要) {
  let 清单文本 = await readFile(new URL('manifest.json', 目录), 'utf8').catch((错误) => {
    if (错误.code === 'ENOENT') return null
    throw 错误
  })
  if (清单文本 === null) return 'The Dafny runtime is missing.'
  let 清单 = JSON.parse(清单文本)
  if (清单.inputs !== 输入摘要) return 'The Dafny runtime was built from different sources.'
  let 实际文件 = (await 列出文件(目录)).filter((文件) => 文件 !== 'manifest.json')
  let 清单文件 = Object.keys(清单.files).sort()
  if (JSON.stringify(实际文件) !== JSON.stringify(清单文件)) return 'The Dafny runtime has missing or extra files.'
  for (let 文件 of 清单文件) {
    if (摘要(await readFile(new URL(文件, 目录))) !== 清单.files[文件]) return 'Runtime file is damaged: ' + 文件
  }
  return null
}
