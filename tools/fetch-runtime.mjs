import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

let 下载基址 = new URL('https://rupnikj.github.io/dafny-verify-browser/')
let 运行时 = new URL('../runtime/', import.meta.url)
let 文件摘要 = JSON.parse(await readFile(new URL('../runtime-lock.json', import.meta.url), 'utf8'))
let 仅检查 = process.argv.includes('--check')

function 摘要(数据) {
  return createHash('sha256').update(数据).digest('hex')
}

async function 同步文件(文件, 预期摘要) {
  let 地址 = new URL(文件, 运行时)
  let 本地数据 = await readFile(地址).catch((错误) => {
    if (错误.code === 'ENOENT') return null
    throw 错误
  })
  if (本地数据 !== null && 摘要(本地数据) === 预期摘要) return
  if (仅检查 === true) throw new Error('Runtime missing or invalid: ' + 文件 + '. Run pnpm runtime:fetch.')

  let 响应 = await fetch(new URL(文件, 下载基址), { signal: AbortSignal.timeout(60000) })
  if (响应.ok === false) throw new Error(文件 + ': HTTP ' + 响应.status)
  let 数据 = Buffer.from(await 响应.arrayBuffer())
  if (摘要(数据) !== 预期摘要) throw new Error('Upstream runtime changed: ' + 文件)
  await mkdir(new URL('.', 地址), { recursive: true })
  await writeFile(地址, 数据)
}

let 文件列表 = Object.entries(文件摘要)
for (let 索引 = 0; 索引 < 文件列表.length; 索引 += 12) {
  await Promise.all(文件列表.slice(索引, 索引 + 12).map(([文件, 预期摘要]) => 同步文件(文件, 预期摘要)))
}
console.log('Dafny runtime: ' + 文件列表.length + ' files')
