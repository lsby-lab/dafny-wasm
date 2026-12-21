import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'

for (let 运行时 of ['node', 'browser']) {
  test(`closing a solver waits for the evaluation in progress (${运行时})`, { timeout: 60000 }, async () => {
    let 工作线程 = new Worker(new URL('./z3-solvers-worker.mjs', import.meta.url), { workerData: 运行时 })
    try {
      let [{ 结果, 途中释放, 剩余上下文 }] = await once(工作线程, 'message')
      assert.equal(途中释放, 0)
      assert.equal(剩余上下文, 0)
      assert.deepEqual(结果, Array(20).fill(['sat', 'unsat']))
    } finally {
      await 工作线程.terminate()
    }
  })
}
