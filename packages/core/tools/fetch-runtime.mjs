import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

let 下载基址 = new URL('https://rupnikj.github.io/dafny-verify-browser/')
let 运行时 = new URL('../runtime/', import.meta.url)
let 文件摘要 = JSON.parse(await readFile(new URL('../runtime-lock.json', import.meta.url), 'utf8'))
// 上游文件通过摘要校验后再应用的修正。z3-api.js 把 SMT 字符串放在临时栈上交给 Z3 线程，
// 线程读取期间栈可能被覆盖；改为在堆上分配，原因见 src/z3-eval.js。
let 修正表 = {
  'z3-api.js': {
    原文: `            return await Mod.async_call(() => Mod.ccall("async_Z3_eval_smtlib2_string", "void", ["number", "string"], [c, str]));
`,
    新文: `            const bytes = new TextEncoder().encode(str + "\\0");
            const ptr = Mod._malloc(bytes.length);
            if (ptr === 0) throw new Error("Z3 ran out of memory while receiving an SMT script.");
            try {
              Mod.HEAPU8.set(bytes, ptr);
              return await Mod.async_call(Mod._async_Z3_eval_smtlib2_string, c, ptr);
            } finally {
              Mod._free(ptr);
            }
`,
    摘要: '6596b1a52c1df3cf06cc66ff11df27d2d7e0aefad6d06412cca8a899a44f7410',
  },
}
let 仅检查 = process.argv.includes('--check')

function 摘要(数据) {
  return createHash('sha256').update(数据).digest('hex')
}

async function 拉取文件(url) {
  let 最后错误
  for (let 尝试 = 0; 尝试 < 5; 尝试++) {
    try {
      let 响应 = await fetch(url, { signal: AbortSignal.timeout(60000) })
      if (响应.ok) return Buffer.from(await 响应.arrayBuffer())
      if (响应.status !== 429 && 响应.status < 500) {
        throw new Error(url.pathname + ': HTTP ' + 响应.status)
      }
      最后错误 = new Error(url.pathname + ': HTTP ' + 响应.status)
    } catch (错误) {
      最后错误 = 错误
      if (错误 instanceof Error && /: HTTP 4\d\d$/.test(错误.message) && !错误.message.endsWith('429')) {
        throw 错误
      }
    }
    await new Promise((r) => setTimeout(r, 1000 * (尝试 + 1)))
  }
  throw 最后错误
}

function 应用修正(文件, 数据) {
  let 修正 = 修正表[文件]
  if (修正 === undefined) return 数据
  let 片段 = 数据.toString('utf8').split(修正.原文)
  if (片段.length !== 2) throw new Error('Runtime patch no longer applies: ' + 文件)
  let 结果 = Buffer.from(片段.join(修正.新文))
  if (摘要(结果) !== 修正.摘要) throw new Error('Runtime patch produced unexpected content: ' + 文件)
  return 结果
}

async function 同步文件(文件, 上游摘要) {
  let 地址 = new URL(文件, 运行时)
  let 本地数据 = await readFile(地址).catch((错误) => {
    if (错误.code === 'ENOENT') return null
    throw 错误
  })
  if (本地数据 !== null && 摘要(本地数据) === (修正表[文件]?.摘要 ?? 上游摘要)) return
  if (仅检查 === true) throw new Error('Runtime missing or invalid: ' + 文件 + '. Run pnpm runtime:fetch.')

  let 数据 = await 拉取文件(new URL(文件, 下载基址))
  if (摘要(数据) !== 上游摘要) throw new Error('Upstream runtime changed: ' + 文件)
  await mkdir(new URL('.', 地址), { recursive: true })
  await writeFile(地址, 应用修正(文件, 数据))
}

let 文件列表 = Object.entries(文件摘要)
for (let 索引 = 0; 索引 < 文件列表.length; 索引 += 6) {
  await Promise.all(文件列表.slice(索引, 索引 + 6).map(([文件, 上游摘要]) => 同步文件(文件, 上游摘要)))
}
console.log('Dafny runtime: ' + 文件列表.length + ' files')
