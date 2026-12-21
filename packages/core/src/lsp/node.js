// Node 语言服务器入口：`dafny-wasm-lsp --stdio`。没有打开的文件在被引入时从磁盘读取。
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createConnection, ProposedFeatures, ResponseError } from 'vscode-languageserver/node'
import { createVerifier } from '../node.js'
import { 启动语言服务器 } from './server.js'

let 连接 = createConnection(ProposedFeatures.all)
启动语言服务器(连接, {
  ResponseError,
  createVerifier: () => createVerifier({ backend: 'wasm' }),
  async readFile(uri) {
    if (uri.startsWith('file:') === false) return null
    return readFile(fileURLToPath(uri), 'utf8').catch((错误) => {
      if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(错误.code)) return null
      throw 错误
    })
  },
})
连接.listen()
