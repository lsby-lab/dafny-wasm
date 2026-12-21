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

### 符号查询

`symbols(source)` 只解析和检查类型，不验证。它一次返回源码中的全部符号，适合编辑器的悬停和跳转。每个符号带有精确范围、声明文本和定义位置，行列号从 1 开始，结束位置不含在内。有类型错误时仍会返回符号，有语法错误时列表为空。传入 `recover: true` 后，有语法错误的地方会被补全或略去，其余代码照常返回符号，`recovered` 为 `true`。该接口只在 WASM 后端可用。

```js
let { symbols } = await verifier.symbols(source)
for (let { range, description, definition } of symbols) console.log(range, description, definition)
```

源码由几段互相独立的代码拼成时，用 `sections` 给出每段的起始行和行数，一段中的语法错误就不会影响其他段。

### 补全

`completions(source, position)` 列出某个位置可以写的名称：点号之后是成员，其余位置是作用域内的变量、声明和关键字。源码可以是没写完的。结果不按已输入的字母过滤，离光标近的声明排在前面。该接口只在 WASM 后端可用。

```js
let { items } = await verifier.completions(source, { line: 10, column: 14 })
for (let { name, kind, description } of items) console.log(name, kind, description)
```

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

### 运行时

`packages/core/runtime/` 由 `packages/core/dotnet/` 里的 C# 源码和固定版本的 Dafny 构建，不提交到仓库。`runtime:fetch` 计算这些源码的摘要，从本仓库标签为 `runtime-<摘要>` 的 GitHub Release 下载对应的运行时，并按包内清单校验每个文件。设置 `DAFNY_WASM_RUNTIME_URL` 可以改用镜像。

修改 C# 源码、补丁或构建脚本后摘要会改变。推送分支后，GitHub Actions 会构建、测试并发布新的运行时，之后即可用 `runtime:fetch` 取得。也可以在本地构建，需要 .NET SDK 8.0.424 和 `wasm-tools`：

```sh
cd packages/core/dotnet && dotnet workload install wasm-tools --skip-manifest-update && cd -
pnpm runtime:build
```

`dotnet` 不在 PATH 时用 `DAFNY_WASM_DOTNET` 指定可执行文件。首次构建会下载 Dafny 源码和 NuGet 包。

## 上游实现

.NET 入口、Dafny 兼容补丁、Boogie 求解器连接和浏览器 Worker 源自 [dafny-verify-browser](https://github.com/rupnikj/dafny-verify-browser/tree/7a7d1b16431336ea191c67e1cadb8f514eab0806)，在此基础上增加了符号查询和诊断范围。Node 入口复用同一套 .NET 程序集，在 Node Worker 中接入对应版本的 Z3。第三方许可见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 和 `licenses/`。

## 持续集成与发布

推送影响运行时的改动或 `packages/core/package.json` 时，GitHub Actions 会先准备运行时。在 `main` 上，如果 `package.json` 里的版本还没有对应的 `v<版本>` 标签，接着就在 Windows 和 Linux 上验证原生 Dafny、Node WASM 和 Chromium，然后创建 GitHub Release、用 npm Trusted Publishing 发布并部署演示站点。

在 npm 包的设置里添加 GitHub Actions Trusted Publisher，组织填 `lsby-lab`，仓库填 `dafny-wasm`，工作流文件填 `ci.yml`，环境留空，并允许 `npm publish`。
