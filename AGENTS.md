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
- `docs/`：设计说明与兼容性文档；界面视觉/交互以 `docs/ux-design-rules.md` 为唯一规范来源，多语言约定见 `packages/openchamber/I18N.md`。

### 文档权威顺序

- **现行界面规则**：`docs/ux-design-rules.md`（唯一规范来源；旧 IDEA 对照与审计报告仅作背景，冲突时以此为准）。
- **当前实现覆盖与缺口**：`docs/spec-coverage.md`；**功能概览**：`docs/git-module-feature.md`、`docs/git-ide-comparison.md`。
- **专题约定**：`docs/git-version-compat.md`（最低 Git 2.20.0）、`packages/openchamber/I18N.md`（多语言）。
- **历史文档（不代表当前实现）**：`docs/git-ide-feature-spec.md`、`docs/git-ux-detail.md`、`docs/ux-audit-2026-12-27.md`、`docs/superpowers/**`。
- 改动交互/视觉规则同步 `docs/ux-design-rules.md`；新增/移除功能同步 `docs/spec-coverage.md` 与 `CHANGELOG.md`；文档命令、相对链接与版本号由 `corepack pnpm run check:consistency` 守卫。

## 代码检索（CodeGraph MCP）

仓库根目录已带 `.codegraph/`（只提交 `.gitignore`，索引数据库/进程文件都在本机，不提交），理解或定位代码时优先用 CodeGraph，不要一上来就 `grep`/`find`/逐个读文件。

- **MCP 工具**：调用 `codegraph_explore`，一次返回相关符号的逐行源码、调用路径与影响范围。工具可能被延迟加载，先按名字加载 schema（`ToolSearch` 查询 `select:mcp__codegraph__codegraph_explore`）再调用。
- **工作目录/多项目**：本仓库是 pnpm workspace，查询 `packages/core`、`packages/openchamber` 等子包时传 `projectPath` 指向对应目录，让工具定位最近的 `.codegraph/`。
- **MCP 不可用时**：退回同名 CLI，例如 `codegraph explore "createBranchPanel"`，输出与 MCP 一致。
- **适用场景**：查符号定义与引用、跨文件调用链、动态分发跳转、改动前评估影响面、回答「某功能怎么实现」。
- **不适用场景**：纯文本搜索（界面文案 `i18n.ts`、注释、README/docs、配置）、已知文件的精确读取、git 历史与分支操作——这些直接用 Grep/Read/Bash。
- **边界**：没有 `.codegraph/` 的仓库或子目录就退回内置检索，不要自行执行 `codegraph init` 或提交索引文件；CodeGraph 结果是导航辅助，修改代码前仍要读源码确认。

## 常用命令

本机未全局安装 pnpm 时统一用 `corepack pnpm`：

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm build:core            # 只构建 core 的 dist（类型检查与测试依赖它）
corepack pnpm build                 # 构建全部包（core → openchamber → vscode）
corepack pnpm lint                  # ESLint 9 扁平配置
corepack pnpm run check:consistency # 文档命令/链接与产品/官网版本一致性
corepack pnpm typecheck             # 全仓类型检查（依赖 core dist）
corepack pnpm run test:unit         # core + openchamber 单测（排除 vscode 包）
corepack pnpm run test:vscode
corepack pnpm run test:blackbox     # 真实 service 进程 + HTTP
corepack pnpm run check:extension   # openchamber-guest-check 接入自检（需先构建）
corepack pnpm run verify            # 本地完整门禁，对应 CI verify（不含桌面集成测试）
```

- 首次拉取或改动 `packages/core` 后先 `corepack pnpm build:core`，否则类型检查、单测与 VS Code 测试可能读到缺失或过期的 `dist`，出现「找不到导出」类假失败。
- 根 `build` / `typecheck` / `verify` 脚本内部都使用 `corepack pnpm`，本机 `pnpm` 不在 PATH 也能运行。
- 集成测试要真实 VS Code 与桌面环境；Linux 下用 `xvfb-run -a`，未在 `verify` 内。
- CI 的 `audit` job 仅告警不阻断；覆盖率与变异测试按需本地执行。

## 每次修改后的本地预览（必做）

改动完成后（含仅改样式/文案）必须重新构建并替换本机已安装的 OpenChamber 扩展，让宿主直接看到效果：

1. 构建：`corepack pnpm build:core`，再 `corepack pnpm --filter git-manager run build`（或直接 `corepack pnpm build` 一次构建三包；改到 `packages/core` 时必须重建 core 的 `dist/`）。
2. 本地日常预览不需要打 zip，直接执行第 3 步替换扩展目录即可；`pack` 仅用于发版前校验，`pack.mjs` 在非 `main` 分支会拒绝执行（需要校验 manifest/入口时用 `corepack pnpm run check:extension`）。
3. 替换本机扩展目录（本机 OpenChamber 已安装的扩展为 `%USERPROFILE%\.config\openchamber\extensions\git-manager`）：先删除旧 `dist/`，再覆盖 `package.json` 与 `dist/`：

   ```powershell
   $dst = "$env:USERPROFILE\.config\openchamber\extensions\git-manager"
   Remove-Item "$dst\dist" -Recurse -Force -ErrorAction SilentlyContinue
   Copy-Item packages/openchamber/package.json "$dst\package.json" -Force
   Copy-Item packages/openchamber/dist "$dst\dist" -Recurse -Force
   ```

4. 如宿主未自动重载，重新打开/刷新 OpenChamber 中的 Git Manager 页面或重启宿主后确认效果。

## 提交规范

- 遵循 Conventional Commits（`commitlint` + `@commitlint/config-conventional`）：
  `feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert`，标题不超过 100 字符。
- husky 钩子（统一用 `corepack pnpm`，本机 `pnpm` 不在 PATH 也能工作）：
  - `pre-commit`：ESLint、`check:consistency`、`build:core`、全仓 `typecheck`、规范守卫用例（`manifest` / `theme-css` / `i18n`）。
  - `commit-msg`：commitlint。
  - `pre-push`：`build:core` + core/openchamber 全量单测。
- 提交前至少确认：`corepack pnpm run verify`（或至少 lint、typecheck、受影响包测试、`check:consistency`）。紧急跳过钩子用 `HUSKY=0 git ...`，事后补跑 `verify`。
- 一个提交只做一件事；工作流、源码、测试修复尽量分开。

## 分支与发布

- 开发走 `dev` 或 `feature/*`，经 PR 合入 `main`；`main` 有分支保护，required check 为 CI 的 `verify`。
- 版本号：`packages/openchamber/package.json` 是产品版本（决定 zip 名与 tag 校验）；`packages/vscode/package.json` 独立版本（决定 vsix 版本）。
- 发版流程：改版本 → 同步 README 徽章 / 官网版本号与下载链接 / `CHANGELOG.md` 版本段落 → `corepack pnpm run check:consistency` → 合入 `main` → `git tag vX.Y.Z` → `git push origin vX.Y.Z`。
  - Release 门禁：tag 必须能从 `main` 到达；tag 版本必须等于 `packages/openchamber/package.json` 版本；`CHANGELOG.md` 必须有 `## [X.Y.Z]` 段落。
  - 产物：`git-manager-X.Y.Z.zip`、`git-manager-vscode-A.B.C.vsix`，并同步到 `release` 分支供「从 Git URL 安装」。
  - 发布串行排队，不会并发强推 `release` 分支。
- `website/**` 有变更时自动部署 GitHub Pages（仅 `main`）。

## UX 与界面规范

完整规则见 `docs/ux-design-rules.md`，改动面板前必读；这里只列必须遵守的硬约束：

- **只走语义层**：组件样式消费 `styles.css` 的 `--gm-*` token 与 `.gm-*` class；禁止写死十六进制颜色、`font-size: Npx`、裸圆角；`--oc-*` 只允许出现在文件顶部 token 块；组件不得单独写暗色覆盖。
- **内联样式仅限运行时几何**：坐标/宽高/transform 等由 JS 计算的值可用内联样式，主题与静态样式一律进 `styles.css`（`theme-helpers.ts` 会校验）。
- **字号刻度固定**：正文 13px（`--gm-text-sm`/`--gm-text-base`）、辅助/徽标 12.5px（`--gm-text-xs`）、控件/分组标题 12px（`--gm-text-label`）、元信息/计数 12px（`--gm-text-2xs`）、标题 16px（`--gm-text-lg`）。组件规则不直接写 rem 字号，统一消费 `--gm-text-*`；1rem 跟随宿主正文字号缩放。层级用缩进、色阶、字重表达，不要靠缩小字号。
- **同类元素复用 class**：分组计数统一 `.gm-branch-group-count`（12px / 400 / `tabular-nums`）；文件夹标题与分支项同为 `--gm-text-sm`（13px）；改样式先找可复用 class，别复制一份再微调。
- **主题与层级**：面板底色用表面色阶 + `--gm-hairline` 分区，不堆 1px 边框、不逐行画线；浮层用 `--gm-popup-bg` / `--gm-popup-shadow`，动效只动 `opacity` / `transform` 并尊重 `prefers-reduced-motion`。
- **文案全部 i18n**：界面可见文案（含 title/placeholder/空态/toast/错误）一律 `t('key')`，新增 key 补齐 12 种语言，禁止硬编码；日期用 `getLang()`。
- **状态与可访问性**：悬停/选中/当前/禁用（置灰 + 原因提示 + 拦截点击）/焦点（`:focus-visible`）齐全；折叠加 `aria-expanded`，开关加 `aria-pressed`，纯图标按钮加 `title` 与 `aria-label`；`hidden` 控制的 flex 容器补 `[hidden] { display: none; }`；颜色不作为唯一信息通道。
- **视觉回归有守卫**：修界面问题必须同步补测试（`theme-css.test.ts` 断言 CSS 规则，组件测试断言语义 class），在 `docs/ux-design-rules.md` 增改规则时保持文档与实现一致。

## 代码约定

- TypeScript strict；ESLint 9 扁平配置见 `eslint.config.mjs`，`@typescript-eslint/no-explicit-any` 为 warn，不要新增无注释的 `any`。
- 组件约定：DOM 用 `html` 模板（自动转义 git 数据，图标等可信片段用 `raw()`）；`t()` 取文案；事件监听与订阅在 `dispose()` 中释放；异步操作设进行中标志防重入，失败要有用户可见反馈。
- 样式改动用 `styles.css` 现有组件分区，新增 token 先确认语义层是否已有可复用项；组件测试用 `theme-helpers.ts` 的 `expectThemedClass` / `expectNoHardcodedHex` / `expectOnlyRuntimeInlineStyles`，只断言语义 class，不断言像素。
- 测试用 vitest；`packages/vscode` 有独立配置与 `vscode` 模块替身，新增 core 导出时记得同步 `src/__tests__/*.test.ts` 里的替身。
- 端到端/集成测试用真实 git 仓库：等待界面状态请用条件轮询（`waitFor`），不要用固定 sleep；新增行为要带成功与失败路径用例。
- 跨平台：路径比较用 `realpathSync.native`，不要假设 POSIX 分隔符或大小写敏感。
- 最低 Git 版本 2.20.0（见 `docs/git-version-compat.md`），新增命令前确认兼容性。
- 文档同步：改动交互/视觉规则同步更新 `docs/ux-design-rules.md`；新增 i18n key 同步 `packages/openchamber/I18N.md` 的域前缀说明；不新建无必要文档。

## CI 速查

| 工作流 | 触发 | 关键门禁 |
| --- | --- | --- |
| `ci.yml` | push `dev`/`main`、PR、手动 | lint → consistency → build → typecheck → 单测 → vscode 单测 → 黑盒 → guest-check → xvfb 集成测试 |
| `release.yml` | tag `v*`、手动 | 来源必须是 main；tag 与包版本一致；产物上传并同步 `release` |
| `package.yml` | push `pkg-*` tag | fork 预览包：build + zip/vsix，挂到同名 prerelease；不校验 main、不写 `release` 分支 |
| `pages.yml` | `main` 上 `website/**` 变更、手动 | 部署 `website/` 到 GitHub Pages |

除上述工作流之外：`dependabot.yml` 每周提依赖与 GitHub Actions 升级 PR，合并前同样要过 CI。
