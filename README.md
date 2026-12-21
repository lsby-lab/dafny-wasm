# dafny-wasm

在 Node.js 和浏览器中运行 Dafny 验证器。输入普通 Dafny 源码，返回验证结论及带行列号的诊断。Node 可调用本机 Dafny，WASM 验证在 Worker 中执行。

## Node.js

```sh
npm install @lsby/dafny-wasm
```

Node 默认在 PATH 中寻找官方 Dafny，找不到时启动 WASM。可以用 `createVerifier({ backend: 'wasm' })` 固定使用 WASM，或用 `createVerifier({ backend: 'native', dafnyPath })` 指定本机可执行文件。原生后端需要支持 JSON 诊断的 Dafny CLI。

`verify` 用法如下。

```js
import { createVerifier } from '@lsby/dafny-wasm'

let verifier = await createVerifier()
try {
  let result = await verifier.verify(`
    method Inc(x: int) returns (y: int)
      ensures y > x
    {
      y := x + 1;
    }
  `)
  console.log(result.verified, result.diagnostics)
} finally {
  verifier.dispose()
}
```

验证器可复用。同一会话中的请求依次执行。可用 `timeLimitSeconds` 设置每条验证义务的时限，或用 `counterexamples: true` 请求反例。用完调用 `dispose()` 释放会话。原生 Dafny 的反例附在诊断文本里，WASM 将反例作为结构化数据返回。

## 浏览器

从 `@lsby/dafny-wasm/browser` 导入同样的 `createVerifier`。将包的 `runtime/` 原样复制到同源静态目录，再把目录 URL 传给验证器。

```js
import { createVerifier } from '@lsby/dafny-wasm/browser'

let verifier = await createVerifier({ runtimeUrl: '/dafny-runtime/' })
let result = await verifier.verify('method Example() { assert 1 + 1 == 2; }')
console.log(result.diagnostics)
verifier.dispose()
```

页面需要跨源隔离。服务器可以设置 `Cross-Origin-Opener-Policy: same-origin` 和 `Cross-Origin-Embedder-Policy: require-corp`，并以 `application/wasm` 提供 WASM 文件。

## 从源码构建与测试

```sh
pnpm install
pnpm runtime:fetch
pnpm exec playwright-core install chromium
pnpm test
pnpm pack
```

可以把 `DAFNY_CHROMIUM_PATH` 设为本机 Chromium 或 Chrome 的可执行文件路径。设置 `DAFNY_NATIVE_PATH` 后，测试也会验证原生选择和诊断。验证入口接收单文件源码。

`runtime:fetch` 按 `runtime-lock.json` 校验每个上游产物的 SHA-256，再对 `z3-api.js` 应用一处修正，避免 Z3 线程读取 SMT 字符串时内容被覆盖。社区站点更新后，如果当前产物的字节已经改变，下载会报错。已生成的安装包含有这批运行时文件，可离线复用这些文件。

## 上游实现

复用 [dafny-verify-browser](https://github.com/rupnikj/dafny-verify-browser/tree/7a7d1b16431336ea191c67e1cadb8f514eab0806) 的 .NET WASM 构建、Dafny 兼容补丁、Boogie 求解器连接和浏览器 Worker。Node 入口复用同一套 .NET 程序集，在 Node Worker 中接入对应版本的 Z3。上游仓库记录了从固定源码构建运行时的方法。第三方许可见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 和 `licenses/`。

## 持续集成与发布

GitHub Actions 在合并请求和 `main` 更新时验证 Windows、Linux 上的原生 Dafny、Node WASM 和 Chromium，并检查 npm 打包。同名版本标签触发发布流程，例如 `package.json` 的版本为 `1.2.3` 时使用标签 `v1.2.3`。流程通过验证后用 npm Trusted Publishing 发布。

在 npm 包的设置里添加 GitHub Actions Trusted Publisher，组织填 `lsby-lab`，仓库填 `dafny-wasm`，工作流文件填 `publish.yml`，环境留空，并允许 `npm publish`。
