import { 打开验证器 } from './session.js'

export async function createVerifier(选项 = {}) {
  if (globalThis.crossOriginIsolated !== true) {
    throw new Error('Dafny WASM requires COOP: same-origin and COEP: require-corp (or credentialless).')
  }

  return 打开验证器((地址) => new Worker(地址, { name: 'dafny-wasm' }), 选项)
}
