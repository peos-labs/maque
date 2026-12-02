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

| 目录 | 职责 |
| --- | --- |
| [apps/cli](apps/cli/) | CLI 及 Web 服务启动入口 |
| [apps/web](apps/web/) | 人工查看与管理界面 |
| [apps/docs](apps/docs/) | 面向使用者的文档站点 |
| [packages/sdk](packages/sdk/) | 核心管理能力及编程接口 |
| [docs](docs/) | 项目工程文档 |
| [specifications](specifications/) | 数据格式及接口规范 |
| [scripts](scripts/) | 工程辅助脚本 |
| [tests](tests/) | 跨模块集成测试 |

当前处于目标与需求讨论阶段。目录仅用于明确职责，不代表功能已实现。后续遵循共识驱动、最小落盘与 Design First 的开发方式。
