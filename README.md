# Maque（麻雀）

遵循 PEOS 规范开发的轻量级单项目管理系统，以 Agent 使用为优先，兼顾人工查看与管理。

麻雀虽小，五脏俱全。

## 已确定的基础方案

- 工程规范：[PEOS v0.1.0](https://github.com/peos-labs/peos/blob/v0.1.0/文档/03-PEOS规范/PEOS核心规范.md)
- 开发语言：TypeScript；运行环境：Node.js 26；模块规范：ESM。
- 仓库组织：pnpm Workspace + Nano-repo。
- 首版权威数据源：Markdown + JSON。
- 默认管理数据目录：被管理项目下的 `.peos/maque/`，支持自定义。
- 产品包：`@peos-labs/maque`；SDK 包：`@peos-labs/maque-sdk`。

## 目录

| 目录                              | 职责                    |
| --------------------------------- | ----------------------- |
| [apps/cli](apps/cli/)             | CLI 及 Web 服务启动入口 |
| [apps/web](apps/web/)             | 人工查看与管理界面      |
| [apps/docs](apps/docs/)           | 面向使用者的文档站点    |
| [packages/sdk](packages/sdk/)     | 核心管理能力及编程接口  |
| [docs](docs/)                     | 项目工程文档            |
| [specifications](specifications/) | 数据格式及接口规范      |
| [scripts](scripts/)               | 工程辅助脚本            |
| [tests](tests/)                   | 跨模块集成测试          |

## 当前进展

已建立开发基础设施：四个 workspace 的包元信息、SDK/CLI 构建、严格类型检查、格式与 lint、CLI 测试，以及独立安装的打包验证。检查通过本地命令运行，不配置 CI 工作流。

SDK 目前是空导出，CLI 仅支持帮助和软件版本；Web 与文档站仍为占位。尚未实现工程管理功能，也未发布 npm 包。领域模型、数据格式和业务接口继续按 Design First 方式单独推进。

领域设计已整理为[首版设计稿 v0.1（评审稿）](docs/design/首版设计稿.md)，分别标明已明确方向、设计选择和待验证项，作为后续 SDK 实现的评审依据。

## 开始开发

使用 `.node-version` 指定的 Node.js 26 和 `package.json` 指定的 pnpm：

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm --filter @peos-labs/maque exec node dist/index.js --help
```

详见[开发说明](docs/development.md)和[本轮建设记录](docs/records/2026-12-03-infrastructure.md)。
