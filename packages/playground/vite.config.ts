import fs from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

const runtimeSrcDir = fileURLToPath(new URL('../core/runtime/', import.meta.url))

function getMimeType(filePath: string): string {
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) return 'text/javascript; charset=utf-8'
  if (filePath.endsWith('.wasm')) return 'application/wasm'
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8'
  return 'application/octet-stream'
}

function serveDafnyRuntimeInDev(): Plugin {
  return {
    name: 'serve-dafny-runtime-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/dafny-runtime', (req, res, next) => {
        const rawPath = (req.url ?? '/').split('?')[0]
        const relPath = decodeURIComponent(rawPath).replace(/^\/+/, '')
        const target = path.resolve(runtimeSrcDir, relPath)
        if (!target.startsWith(runtimeSrcDir)) {
          res.statusCode = 403
          res.end()
          return
        }
        fs.stat(target, (err, stat) => {
          if (err || !stat.isFile()) {
            next()
            return
          }
          res.setHeader('Content-Type', getMimeType(target))
          res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
          res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
          fs.createReadStream(target).pipe(res)
        })
      })
    },
  }
}

function copyDafnyRuntimeOnBuild(): Plugin {
  let outDir = 'dist'
  return {
    name: 'copy-dafny-runtime-build',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    async closeBundle() {
      const dstBase = fileURLToPath(new URL(`${outDir}/dafny-runtime/`, new URL('.', import.meta.url)))
      await mkdir(dstBase, { recursive: true })
      await cp(runtimeSrcDir, dstBase, { recursive: true })
    },
  }
}

export default defineConfig({
  base: './',
  server: {
    headers: isolationHeaders,
    fs: { allow: ['../..'] },
  },
  preview: {
    headers: isolationHeaders,
  },
  optimizeDeps: {
    exclude: ['@lsby/dafny-wasm'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 5000,
  },
  plugins: [serveDafnyRuntimeInDev(), copyDafnyRuntimeOnBuild()],
})
