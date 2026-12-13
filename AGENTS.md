# AGENTS.md

本文件面向在本仓库工作的 AI 代理（以及人类协作者），约定仓库边界、常用命令与提交/发布规则。
改动本文件时保持简短，只写「读代码看不出来」或「必须遵守」的内容。

## 仓库边界（最重要）

- 本仓库是个人 fork：`Meiuxs/git-manage`，上游为 `GuoChen-thlg/git-manage`。
- **只推 fork**：`origin` 指向 `https://github.com/Meiuxs/git-manage`（第二条 push URL 是本机 GitLab 写镜像，见下节），所有 `git push`、tag、Release、GitHub Pages 都在 fork 上完成。
- **禁止**向上游 push、开 PR、改上游配置；也不要擅自 `git remote add upstream` 或向同名远端推送。
- 需要把改动回馈上游时，先在本仓完成并在 PR 描述里说明，由维护者自行决定是否提交上游。
- 网址、徽章、扩展元数据统一指向 fork（`Meiuxs/git-manage`、`meiuxs.github.io/git-manage`）；版权与上游致谢保留原样，不要改成 fork。

## 双源端（fork + 自建 GitLab）

`origin` 挂了两条 push URL，顺序固定：先 GitHub `git@github.com:Meiuxs/git-manage.git`，
再本机 GitLab `http://localhost:8929/root/git-manage.git`。fetch 仍只走 GitHub。

- `git push origin <ref>`（含 tag）会顺序推两个远端，一次把两边同步；不要给两边各建一个 remote 名。
- 两边的推送互不中断：GitLab 没起或没权限时退出码非 0，但 GitHub 那条已经推完。
  判断结果看输出里每条 URL 的段落，别只看 `$LASTEXITCODE`。
- GitLab 是**写镜像**：分支、提交、MR 一律以 GitHub 为准，不要在 GitLab 上改完当来源，
  也不要只推一边。要从 GitLab 取内容就显式 `git fetch http://localhost:8929/root/git-manage.git`。
- CI / Release / GitHub Pages 只在 GitHub（`.github/workflows`）；GitLab 侧不跑流水线，不承担任何发布门禁。
- 认证：GitLab 凭据存在 Windows 凭据管理器（`git:http://localhost:8929`），失效时
  `glab auth login --hostname localhost:8929` 或重新输入用户名 + Personal Access Token。
- GitLab 地址保留 `localhost` 是为了命中已存的凭据；本机用浏览器 / `Invoke-WebRequest` 访问时改用
  `127.0.0.1:8929`（`localhost` 先解析到 `::1` 会超时），git 走 curl 会自动回退到 IPv4。

## 项目结构

pnpm monorepo（`pnpm-workspace.yaml` → `packages/*`）：

- `packages/core`：Git 逻辑与命令封装，tsup 构建到 `dist/`，其它包都依赖它。
- `packages/openchamber`：OpenChamber 扩展，esbuild 打 panel 与服务端，`pack` 产出 zip。
- `packages/vscode`：VS Code 扩展，esbuild 构建，`package` 产出 vsix。
- `website/`：GitHub Pages 静态站点（中英双语，无构建步骤，直接上传）。
- `docs/`：设计说明与兼容性文档。

## 常用命令

本机未全局安装 pnpm 时统一用 `corepack pnpm`：

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm build                 # 必须先构建：其它包与 vscode 测试读 core 的 dist
corepack pnpm lint                  # ESLint 9 扁平配置
corepack pnpm -r typecheck
corepack pnpm exec vitest run       # core + openchamber 单测（排除 vscode 包）
corepack pnpm --filter git-manager-vscode run test
corepack pnpm run test:blackbox     # 真实 service 进程 + HTTP
```

- 跑 `packages/vscode` 的测试前先 `corepack pnpm --filter @git-manage/core run build`，
  否则测试解析到的是旧的 `dist`，会出现「找不到导出」之类的假失败。
- 集成测试要真实 VS Code 与桌面环境；Linux 下用 `xvfb-run -a`。
- 根脚本里的 `pnpm -r ...` 依赖 pnpm 在 PATH；CI 由 `pnpm/action-setup` 提供，本地缺 pnpm 时改用 `corepack pnpm -r ...`。

## 提交规范

- 遵循 Conventional Commits（`commitlint` + `@commitlint/config-conventional`）：
  `feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert`，标题不超过 100 字符。
- husky 钩子：`pre-commit` 跑全仓 `pnpm typecheck`，`commit-msg` 跑 commitlint。
- 提交前至少确认：`pnpm lint`、`pnpm -r typecheck`、受影响包的测试通过。
- 一个提交只做一件事；工作流、源码、测试修复尽量分开。

## 分支与发布

- 开发走 `dev` 或 `feature/*`，经 PR 合入 `main`；`main` 有分支保护，required check 为 CI 的 `verify`。
- 版本号：`packages/openchamber/package.json` 是产品版本（决定 zip 名与 tag 校验）；`packages/vscode/package.json` 独立版本（决定 vsix 版本）。
- 发版流程：改版本 → 合入 `main` → `git tag vX.Y.Z` → `git push origin vX.Y.Z`。
  - Release 门禁：tag 必须能从 `main` 到达；tag 版本必须等于 `packages/openchamber/package.json` 版本。
  - 产物：`git-manager-X.Y.Z.zip`、`git-manager-vscode-A.B.C.vsix`，并同步到 `release` 分支供「从 Git URL 安装」。
  - 发布串行排队，不会并发强推 `release` 分支。
- `website/**` 有变更时自动部署 GitHub Pages（仅 `main`）。

## 代码约定

- TypeScript strict；ESLint 9 扁平配置见 `eslint.config.mjs`，`@typescript-eslint/no-explicit-any` 为 warn，不要新增无注释的 `any`。
- 测试用 vitest；`packages/vscode` 有独立配置与 `vscode` 模块替身，新增 core 导出时记得同步 `src/__tests__/*.test.ts` 里的替身。
- 端到端测试用真实 git 仓库：等待界面状态请用条件轮询（`waitFor`），不要用固定 sleep。
- 跨平台：路径比较用 `realpathSync.native`，不要假设 POSIX 分隔符或大小写敏感。
- 最低 Git 版本 2.20.0（见 `docs/git-version-compat.md`），新增命令前确认兼容性。

## CI 速查

| 工作流 | 触发 | 关键门禁 |
| --- | --- | --- |
| `ci.yml` | push `dev`/`main`、PR、手动 | lint → build → typecheck → 单测 → 黑盒 → xvfb 集成测试 |
| `release.yml` | tag `v*`、手动 | 来源必须是 main；tag 与包版本一致；产物上传并同步 `release` |
| `package.yml` | push `pkg-*` tag | fork 预览包：build + zip/vsix，挂到同名 prerelease；不校验 main、不写 `release` 分支 |
| `pages.yml` | `main` 上 `website/**` 变更、手动 | 部署 `website/` 到 GitHub Pages |

除上述工作流之外：`dependabot.yml` 每周提依赖与 GitHub Actions 升级 PR，合并前同样要过 CI。
