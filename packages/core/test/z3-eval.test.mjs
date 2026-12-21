import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'

for (let 运行时 of ['node', 'browser']) {
  test(
    `Z3 reads the complete SMT script while other calls reuse the stack (${运行时})`,
    { timeout: 60000 },
    async () => {
      let 工作线程 = new Worker(new URL('./z3-eval-worker.mjs', import.meta.url), { workerData: 运行时 })
      try {
        let [结果] = await once(工作线程, 'message')
        assert.deepEqual(结果, Array(20).fill('sat'))
      } finally {
        await 工作线程.terminate()
      }
    },
  )
}
