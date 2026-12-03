# 本地开发

## 环境

- Node.js 26；当前开发版本记录于根目录 `.node-version`。
- pnpm 的准确版本记录于根目录 `package.json` 的 `packageManager`。
- TypeScript、ESLint 等工具统一安装在根目录，具体版本由 `pnpm-lock.yaml` 固定。

先用已有的 Node.js 版本管理器切换环境，例如 `fnm install`、`fnm use` 会读取 `.node-version`。然后安装根目录指定的 pnpm 版本：

```sh
npm install --global pnpm@11.28.4
pnpm install --frozen-lockfile
pnpm check
```

在 Windows PowerShell、macOS 和 Linux 中使用相同的 pnpm 命令。Windows 也可以在 WSL 中开发，Windows 与 WSL 各自安装依赖，避免共享 `node_modules`。

## 常用命令

| 命令                   | 用途                                                               |
| ---------------------- | ------------------------------------------------------------------ |
| `pnpm build`           | 按依赖顺序编译 SDK、CLI，产出 ESM JavaScript；SDK 同时产出声明文件 |
| `pnpm typecheck`       | 检查包源码、工程脚本及测试的严格类型                               |
| `pnpm lint`            | 检查源码及工具配置                                                 |
| `pnpm format`          | 格式化当前工程文件，保留既有历史记录原文                           |
| `pnpm format:check`    | 只检查格式                                                         |
| `pnpm test`            | 构建并运行基于 `node:test` 的 CLI 检查                             |
| `pnpm verify:packages` | 构建、打包，在仓库外的临时项目中离线安装并验证交付物               |
| `pnpm check`           | 执行上述全部本地检查                                               |
| `pnpm clean`           | 清理构建产物及预留的本地打包目录，保留依赖和工程管理数据           |

新增测试放在 `tests/*.test.ts`，后续按实际模块需要调整组织。工程脚本和测试由 Node.js 直接运行 TypeScript，类型由 `tsc` 独立检查；交付包只运行编译后的 JavaScript。

## Workspace 边界

`packages/sdk` 承载将来确定的核心能力；`apps/cli` 通过 `workspace:*` 声明对 SDK 的依赖。新增核心业务规则应先明确契约，再由各操作入口复用。SDK 当前仅有空导出，CLI 当前只有帮助和软件版本。

`apps/web`、`apps/docs` 已注册为私有 workspace，目前仅保留说明和包元信息。选定功能范围后再加入框架、开发服务和构建配置；根命令仅执行已有脚本，不将这两个入口视为已经构建或测试的应用。

源码使用 TypeScript 和 ESM。Node.js 代码使用 `NodeNext` 模块解析，内部相对导入写交付后的 `.js` 扩展名。浏览器代码后续应使用独立配置，不直接继承 Node.js 的类型环境。

## 依赖与本地检查

添加或更新依赖使用 pnpm，并同时提交锁文件。编译和类型检查使用 TypeScript 7.0.2（`typescript-native` 别名，提供 `tsc`）；`typescript` 别名指向 `@typescript/typescript6@6.0.2`，为当前 `typescript-eslint` 提供所需的 6.x 编译器 API。两个入口分别提供 `tsc` 与 `tsc6`，避免同名命令冲突。该配置依据 [TypeScript 官方的并行使用说明](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6.0)。

`pnpm exec tsc --version` 应报告 7.0.2；打包消费者检查同样显式使用 `typescript-native` 的编译器。使用 `typescript-native` 作为 7.0 编译器别名，避免与当前 lint 工具可选的 `@typescript/native` 7.1 API peer 同名。工具 API 的兼容依赖不表示构建退回 6.x，也不表示其他依赖自动升级。

安装时检查 Node.js/pnpm 版本，依赖使用准确版本。新增依赖默认要求已发布至少 24 小时；带安装构建脚本的依赖须显式配置允许项。确有需求时可以随相关变更修订配置。

检查由开发者或 Agent 在本地运行 `pnpm check`，本轮不配置 CI 工作流。Dependabot 每周提出 npm 依赖更新供检查和评审。

## 打包与后续发布

两个产品包都使用 `files: ["dist"]` 白名单，npm 仍会包含包说明和元信息。打包验证检查内容边界、`workspace:*` 替换、离线安装、CLI 可执行入口、SDK 的 ESM 导入和 TypeScript 声明解析；临时路径包含空格，验证路径处理。

需要人工检查归档时可执行：

```sh
pnpm build
pnpm --filter @peos-labs/maque-sdk pack --pack-destination .artifacts
pnpm --filter @peos-labs/maque pack --pack-destination .artifacts
```

当前版本 `0.0.0` 只标识工程骨架。所有包均为 `private: true`，未选定软件许可，包元信息使用 `UNLICENSED`；这些设置不表示已发布产品。实际发布前应确定许可、版本、变更说明和所需功能验收，再修改发布配置。当前不建设自动发布流程。
