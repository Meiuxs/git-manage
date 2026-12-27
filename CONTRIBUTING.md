# 贡献指南

感谢你对本项目的关注！项目的定位、功能特性与未来规划请先阅读 [README](README.md)。欢迎通过 Issue 讨论想法、报告问题，也欢迎直接提交 Pull Request。

## 开发环境

- Node.js 22 及以上
- pnpm 9（版本由仓库根目录 `package.json` 的 `packageManager` 字段锁定，推荐执行 `corepack enable` 让 Node 自动管理 pnpm 版本）

准备步骤：

```bash
# 克隆仓库
git clone https://github.com/Meiuxs/git-manage.git
cd git-manage

# 安装依赖（安装过程会通过 prepare 脚本自动启用 husky 提交钩子）
pnpm install
```

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm test` | 以 watch 模式运行 vitest，开发时边改边测 |
| `pnpm run test:unit` | 一次性运行 core + openchamber 单测，提交前自检用 |
| `pnpm run test:vscode` | 运行 VS Code 扩展单测与端到端流程测试 |
| `pnpm run test:blackbox` | 启动真实 service 进程，通过 HTTP 验证协议与副作用 |
| `pnpm run check:consistency` | 校验文档命令/相对链接与产品/官网版本一致性 |
| `pnpm run check:extension` | 用 `openchamber-guest-check` 自检已构建的扩展包 |
| `pnpm typecheck` | 对 core、openchamber、vscode 做全量 TypeScript 类型检查 |
| `pnpm build` | 构建全部包（core、openchamber、vscode） |
| `pnpm lint` | 运行 ESLint 9 扁平配置检查 |
| `pnpm run verify` | 本地完整门禁：一致性、lint、build、typecheck、单测、VS Code 单测、黑盒与扩展自检（不含桌面集成测试） |

> 类型检查、单测与 VS Code 测试依赖 `packages/core/dist`，改动 core 或首次拉取后先执行 `pnpm run build:core`（或 `pnpm build`）。本机未全局安装 pnpm 时把上述命令的 `pnpm` 换成 `corepack pnpm`。

## 提交规范

本仓库使用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)，提交信息格式为：

```
<type>: <subject>
```

`type` 取值：`feat`（新功能）、`fix`（缺陷修复）、`docs`（文档）、`chore`（杂项）、`ci`（持续集成）、`refactor`（重构）、`test`（测试）、`style`（代码风格）、`perf`（性能）、`build`（构建）、`revert`（回滚）。`subject` 用中文简述改动内容。

仓库中的真实示例：

- `feat: 删除分支去掉确认直接删并支持 IDEA 式还原通知`
- `fix: 修复删除分支不可用问题`
- `docs: 新增规格覆盖盘点文档`

提交与推送时有钩子自动执行（均使用 `corepack pnpm`，不依赖全局 pnpm）：

- **pre-commit**：ESLint、文档/版本一致性、core 构建、全仓类型检查与前端规范守卫用例（`manifest` / `theme-css` / `i18n`），不通过则提交被拦截
- **commit-msg**：使用 commitlint 校验提交信息格式，不符合 Conventional Commits 会被拦截
- **pre-push**：core 构建 + core/openchamber 全量单测

紧急情况下可用 `HUSKY=0 git ...` 跳过钩子，但事后必须补跑 `pnpm run verify`。

## 分支与 PR

- 开发走 `dev` 或 `feature/*`（可从 `dev` 拉出特性分支），经 PR 合入 `main`
- 单个 PR 只解决一个问题，改动聚焦、便于评审
- PR 描述请说清楚动机（解决什么问题）与做法（如何解决的）
- CI 必须全绿：lint、一致性检查、构建、类型检查、core/openchamber 单测、VS Code 单测、黑盒测试、扩展自检与真实 VS Code 集成测试均需通过（依赖漏洞审计仅告警）
- 行为变更（新功能或修复）需要附带测试，或同步更新已有测试

## 报告问题

请使用仓库的 Issue 模板提交：

- **Bug 反馈**：请提供清晰的复现步骤（操作路径、相关分支或仓库状态）与环境信息（操作系统、OpenChamber 版本、本项目版本）
- **功能建议**：请描述使用场景与期望行为，欢迎附上 IntelliJ IDEA 中对应交互的说明，便于对齐交互细节

## 架构速览

项目为 pnpm workspace，包含三个包与一个静态站点：

- **`packages/core`**：纯 TypeScript 实现的 Git 能力层，不依赖任何编辑器，可独立复用，供 OpenChamber、VS Code 等宿主共享
- **`packages/openchamber`**：OpenChamber 扩展包，包含 panel（面板 UI）与 service（服务端，执行 Git 命令）两部分，依赖 core 提供的 Git 能力
- **`packages/vscode`**：VS Code 扩展，包含侧边栏视图、底部完整面板与扩展命令，同样复用 core
- **`website/`**：GitHub Pages 静态官网（无构建步骤，直接部署）

以下文档可作为贡献方向的参考：

- [docs/ux-design-rules.md](docs/ux-design-rules.md)：面板视觉与交互规范（界面改动必读）
- [packages/openchamber/I18N.md](packages/openchamber/I18N.md)：多语言机制与新增文案约定
- [docs/git-ide-feature-spec.md](docs/git-ide-feature-spec.md)：IntelliJ IDEA Git 工具窗的功能规格（功能对照参考）
- [docs/spec-coverage.md](docs/spec-coverage.md)：规格实现覆盖情况盘点（历史快照，最新状态以代码与 CHANGELOG 为准）
- [packages/vscode/README.md](packages/vscode/README.md)：VS Code 扩展功能与命令说明
- [AGENTS.md](AGENTS.md)：仓库边界、常用命令、UX/开发约定与 CodeGraph 检索说明
