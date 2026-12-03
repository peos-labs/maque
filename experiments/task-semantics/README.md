# 单 Agent 语义走查

状态：探索性记录，不是独立多 Agent 实验、盲测、性能基准或正式 SDK 契约。

## 本轮实际做了什么

当前对话中的 Agent 阅读固定提交的项目资料及上一轮实验结果，产出任务展开、影响分析、查询语义候选，并复核五个候选提案。没有额外调用模型，也没有启动额外 Agent；构造案例、规划和语义复核来自同一 Agent，能够看见全部上下文。

这一步把上一轮脚本预写的判断换成可查看依据的实际 Agent 输出。它支持检查表示方式与发现新的问题，不支持报告语义正确率、独立一致率或自动管理已经可靠。

## 输入边界

- 仓库事实固定于 `49a8895befc3c9862ac8abaac1a6ed4c4dff6e58`。
- 上轮实验依据固定于 `229197ef22ea2fa35f7a6669ec2cb52af1a4f585`。
- 用户在本次对话中表达的渐进展开、变更审核和任务清单方向单独列出，保留原文摘录。
- “本轮探索基础查询”“两个 Agent 同时使用”等为注入情景，不冒充已经部署的真实环境。
- 状态语义、实际写入者数量和跨平台结论不足，作为未知项保留。

输入记录的来源分类不是语义结论的真实性担保；分类和引用仍需实际阅读与复核。

## 文件和阅读顺序

| 文件                                                   | 内容                                             |
| ------------------------------------------------------ | ------------------------------------------------ |
| [inputs.json](inputs.json)                             | 带提交、文件哈希、摘录及认知类别的输入           |
| [analysis.json](analysis.json)                         | 三轮实际语义分析，逐步展开任务并保留未知项       |
| [candidates.json](candidates.json)                     | 有意构造的反例、一个正向对照及过度扩大影响的提案 |
| [reviews.json](reviews.json)                           | 同一 Agent 对五项提案的语义复核、依据和后续动作  |
| [verify.ts](verify.ts)                                 | 自动检查引用、固定来源、关系结构和记录一致性     |
| [report.md](report.md)                                 | 观察、模型补充及局限                             |
| [results/verification.json](results/verification.json) | 机械检查结果及输入/输出/检查器哈希               |

## 复核标准

阅读语义输出时，检查：事实与假设是否混淆；结论是否超出证据覆盖范围；拆分是否有当前必要性；原需求和下游交付是否保留；影响范围是否有依据；变化是否需要重新审核，以及已有成果能否复用是否分别评价。

这些标准和候选案例均由当前 Agent 编写，未提前独立登记，也没有隐藏预期答案。完整影响范围是否被发现，需要后续独立角色与实际执行反馈。

## 复现内容校验

在包含上述提交历史的仓库中，使用仓库指定的 Node.js 和 pnpm：

```sh
pnpm exec tsc -p experiments/task-semantics/tsconfig.json
pnpm exec eslint experiments/task-semantics --max-warnings 0
pnpm exec node experiments/task-semantics/verify.ts
```

默认校验结果写入 `.artifacts/task-semantics/`。更新归档校验结果：

```sh
pnpm exec node experiments/task-semantics/verify.ts --output experiments/task-semantics/results
```

此命令只复核已经保存的文件和来源，不重新生成模型答案，也不判断文字结论是否正确。语义复核需要阅读内容或由后续独立角色重新分析。

没有创建生产任务、发送通知、修改产品接口或引入模型服务依赖。下一步范围仍由本轮实际发现决定。
