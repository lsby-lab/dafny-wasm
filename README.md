# dafny-wasm

在 Node.js 和浏览器中运行 Dafny，不需要安装 .NET、Dafny 或 Z3。包里有验证器、编辑器查询接口和标准的 LSP 语言服务器。Node 也可以调用本机 Dafny，WASM 版本在 Worker 中执行。

在线试用：[lsby-lab.github.io/dafny-wasm](https://lsby-lab.github.io/dafny-wasm/)，一个完全在浏览器中运行的 Dafny 编辑器。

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

WASM 后端的失败诊断还说明原因：`related` 指向没有证明的契约，`condition` 是没有证明的条件，`fixes` 是可以尝试的插入。`declarations` 列出每个声明的结论和耗时。

### 多文件

程序使用 `include` 时，用 `files` 传入可以引入的文件，用 `file` 说明源码自己的路径。验证、编译、符号查询和补全都接受这两个选项。文件只从 `files` 读取，不访问磁盘。

```js
let result = await verifier.verify('include "Lib/Tree.dfy"\nmethod Main() {}', {
  file: 'Main.dfy',
  files: { 'Lib/Tree.dfy': 'datatype Tree = Leaf | Node(left: Tree, right: Tree)' },
})
```

位置在其他文件里时，诊断和定义带有 `file`。被引入的文件参与类型检查，但不在这次请求中验证，与官方命令行一致。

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

## 语言服务器

`dafny-wasm-lsp` 是标准的 LSP 语言服务器，支持 LSP 的编辑器可以直接接入。例如 Neovim：

```lua
vim.lsp.start({ name = 'dafny-wasm', cmd = { 'npx', '-p', '@lsby/dafny-wasm', 'dafny-wasm-lsp', '--stdio' } })
```

- 修改后自动检查语法和类型，然后验证。诊断附带没有证明的条件，并指向相关契约。
- 悬停、跳转到定义（包括 `include` 的文件）、查找引用、高亮同一符号、补全和语义着色。代码没写完时仍然可用。
- 每个声明上方显示验证结论和耗时（CodeLens），失败处提供插入 `requires` 或 `assert` 的快速修复。
- 引入的文件以编辑器中的内容为准，没有打开的从磁盘读取。被引入的文件变化后，会重新检查引入它的文档。

设置通过 `initializationOptions` 传入，也可以之后用 `workspace/didChangeConfiguration` 的 `settings.dafny` 修改：

| 设置               | 含义                                                                        |
| ------------------ | --------------------------------------------------------------------------- |
| `verification`     | `change`（默认）在修改后验证，`save` 在保存后验证，`off` 只在收到请求时验证 |
| `timeLimitSeconds` | 每条验证义务的时限，0 使用 Dafny 的默认值                                   |
| `counterexamples`  | 为 `true` 时，在失败诊断里附上反例                                          |

另有几个自定义消息：请求 `dafny/verify` 立即验证并返回完整结果，通知 `dafny/cancelVerification` 取消验证，请求 `dafny/compile` 编译成 JavaScript，服务器用通知 `dafny/verificationStatus` 报告进度和每个声明的结论。类型见 `@lsby/dafny-wasm/lsp/browser`。

语言服务器使用两个 WASM 实例，验证进行中仍能响应其他查询。

在浏览器中，服务器运行在当前页面，通过 `MessagePort` 与任意 LSP 客户端通信。运行条件和 `runtimeUrl` 与下一节相同。

```js
import { startBrowserLanguageServer } from '@lsby/dafny-wasm/lsp/browser'

let channel = new MessageChannel()
startBrowserLanguageServer(channel.port1, { runtimeUrl: '/dafny-runtime/', rootUri: 'file:///project/' })
// 把 channel.port2 交给 LSP 客户端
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
