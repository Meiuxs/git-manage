# 工作区（本地更改）工作台设计

- 日期：2026-12-14
- 状态：已实现（2026-12-14 历史设计稿；当前实现与规范以 `docs/ux-design-rules.md`、`docs/spec-coverage.md` 与源码为准）
- 影响包：`packages/core`、`packages/openchamber`
- 相关文档：`docs/git-module-feature.md`（功能表）、`docs/git-version-compat.md`

## 1. 背景

当前面板只承接了「历史分析」：分支树、提交列表、提交详情、提交差异并排/统一视图。工作区改动没有承接——没有暂存区列表，没有 stage/unstage/discard，也没有提交表单。用户为了交付一次提交仍然要切回其它 Git 客户端。

core 其实已经具备大部分原语（`getStatus`、`add`、`unstage`、`discard`、`stash`、`commit`、`amendCommit`、`getWorkingDiff`、`getStagedDiff`、`getFileDiff`），但这两个 UI（OpenChamber 面板与 VS Code 扩展）都没有调用它们：面板侧只有 `/git-status` 被用于「比较分支时取当前分支名」，`state.gitStatus` 字段几乎是死代码。本设计把这些原语接到一个新的工作区视图上。

## 2. 目标与验收标准

目标：让 git-manage 成为日常 Git 操作的主场，在工作台内完成「看改动 → 暂存 → 写提交信息 → 提交（可选推送）」的闭环。

验收标准（全部可手动验证）：

1. 仓库有改动时打开面板默认进入「本地更改」；工作区干净时默认进入「所有提交」。
2. 本地更改视图显示「未暂存」「已暂存」两组文件，带状态徽标与已知行数统计；左栏徽标显示去重后的改动文件数。
3. 选中文件后右栏展示对应侧的差异；未跟踪文件展示为全新增，二进制文件与超大文件给出明确提示。
4. 文件级暂存、取消暂存、丢弃可用；操作完成后列表、计数、选中项在一个渲染周期内更新。
5. 同一文件同时存在已暂存与未暂存改动（`MM`）时，两侧列表都出现，并带「另一侧也有改动」提示。
6. 填写 Subject 后可提交；可选 Description、Amend；「提交并推送」可完成提交后推送，无 upstream 时先确认再设置。
7. 提交成功后分支 ahead/behind 与历史列表刷新；推送失败只报错，不自动 pull、不自动 force。
8. 提交失败（含 pre-commit 钩子输出）有可读错误，表单内容保留。

## 3. 范围

### 3.1 包含

- core：工作区状态取数、单文件工作区差异、提交与推送原语补齐。
- service：工作区状态/差异/暂存/取消/丢弃/提交路由，`/git-push` 扩展。
- OpenChamber 面板：左栏视图导航、工作区双列表、提交表单、右栏差异、右键菜单、空态、轮询。
- i18n：12 种语言补齐 key（现有测试强制 key 全等）。
- 测试：core 单测、service 路由测试、面板组件测试、一条黑盒场景。
- 文档：功能表状态、CHANGELOG。

### 3.2 不包含

- 块级（hunk）与行级暂存。
- 三方冲突解决编辑器（只展示冲突标记并允许 `git add` 标记已解决）。
- 多选批量操作（v1 只做单选 + 区块级全部暂存/全部取消暂存）。
- 工作区视图的放大窗口（⤢）；右栏本身可拖动调宽。
- 提交模板、签名（`-S`）、`--no-verify`、提交后自动 pull/rebase。
- VS Code 扩展的工作区 UI（该包是独立 webview，另立设计）。
- 忽略文件管理（`.gitignore` 编辑）。

## 4. 决策记录

| # | 决策 | 结论 |
| --- | --- | --- |
| 1 | 入口 | 主导航双目的地：「本地更改」与「所有提交」并列，位于分支树之上 |
| 2 | 暂存粒度 | 文件级 |
| 3 | 提交动作 | 「提交」+「提交并推送」两个按钮 |
| 4 | 刷新 | 视图可见时轮询 + 操作后立即刷新 + 窗口 focus 刷新 |
| 5 | 实现路线 | 独立状态切片 + 新组件，历史视图的 `state.diffs` 不动 |
| 6 | 数据模型 | `staged[]` 与 `unstaged[]` 两个数组，各自带统计 |
| 7 | 未跟踪文件 | 进 `unstaged`，丢弃 = 删除文件（强确认） |
| 8 | 多选 | v1 单选；批量仅区块级「全部」按钮 |
| 9 | 提交框 | 中栏底部固定；Subject/Description/Amend/两按钮 |
| 10 | 无 upstream | 弹确认后 `push -u`，不静默推送 |
| 11 | 默认视图 | 有改动 → 本地更改；干净 → 所有提交；会话内记忆 |
| 12 | 冲突文件 | 显示冲突徽标，允许暂存（标记已解决）并提示 |
| 13 | 提交信息 | 仅内存，提交成功后清空，重载不恢复 |
| 14 | 重命名 | 显示 `old → new`，操作只用新路径 |
| 15 | 轮询 | 3 秒、上一次未完成则跳过、离开视图停止 |
| 16 | 默认选中 | 第一个未暂存文件，否则第一个已暂存文件 |
| 17 | 操作后选中 | 推进到同列表下一个，空则切另一列表首个，再空清空右栏 |
| 18 | MM 提示 | 两侧列表互标「另一侧也有改动」 |
| 19 | 左栏徽标 | 去重文件数 |
| 20 | 丢弃确认 | 逐文件确认，untracked 文案强调删除 |
| 21 | 推送失败 | 只报错并提示先拉取，不 force、不自动 pull |
| 22 | 快捷键 | 仅输入框内 `Cmd/Ctrl+Enter` 提交 |
| 23 | 错误展示 | 提交失败弹窗 + stderr 尾部 10 行；其他操作 toast |
| 24 | i18n | 12 语言补齐，zh-CN/zh-TW/en 由人工审 |
| 25 | 测试 | core + service + 组件 + 黑盒（本地 bare 仓库） |
| 26 | 空态 | 中栏空态图标与文案；右栏为提示态 |
| 27 | 发布范围 | 仅 OpenChamber；VS Code 扩展另立设计 |
| 28 | 提交执行方式 | 走 service 后台任务（hooks 可能很慢） |
| 29 | 差异预览组件 | 新建独立预览组件，不重构历史视图的 `file-diff.ts` |

## 5. 总体架构

```
┌─────────────── packages/openchamber/panel ───────────────┐
│ view-nav ── 切换 view: 'workspace' | 'history'            │
│                                                           │
│ workspace-view（中栏）                                    │
│   ├─ workspace-file-list（未暂存）  ──┐                    │
│   ├─ workspace-file-list（已暂存）    ├─ 操作 → service     │
│   └─ commit-form（底部）             ──┘                    │
│                                                           │
│ workspace-diff-preview（右栏）← 选中项差异                 │
│ history 分支：commit-list + file-diff（不变）              │
└──────────────────────────────┬────────────────────────────┘
                               │ serviceCall / runJob
┌──────────────────────────────▼────────────────────────────┐
│ service/main.ts  /git-workspace-status … /git-commit(job) │
└──────────────────────────────┬────────────────────────────┘
┌──────────────────────────────▼────────────────────────────┐
│ core: workspace.ts + diff.ts 扩展 + staging.ts 提交/推送   │
└───────────────────────────────────────────────────────────┘
```

历史视图的任何状态与组件保持原样；工作区只读写 `state.workspace` 与 `state.view`。

## 6. core 设计

### 6.1 类型（`packages/core/src/git/types.ts`）

```ts
export type WorkspaceSection = 'staged' | 'unstaged';

/** 差异请求的 section：未跟踪文件单独取值（不进 WorkspaceStatus 的数组，仅用于取数） */
export type WorkspaceDiffSection = WorkspaceSection | 'untracked';

export interface WorkspaceFileEntry {
  path: string;
  /** 重命名/复制前的路径 */
  oldPath?: string;
  status: FileStatus;
  /** 已知时为该侧增删行数；未跟踪文件在首次加载差异前为空 */
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

export interface WorkspaceStatus {
  currentBranch: string;
  /** 是否已有 HEAD（空仓库为 false，Amend 需禁用） */
  hasCommits: boolean;
  /** 当前分支的 upstream，如 origin/main；没有则为 null */
  upstream: string | null;
  /** 已配置的远程名，用于无 upstream 时选择推送目标 */
  remotes: string[];
  ahead: number;
  behind: number;
  staged: WorkspaceFileEntry[];
  unstaged: WorkspaceFileEntry[];
  /** 冲突文件路径（UU/AA/DD/AU/UA/DU/UD） */
  conflicted: string[];
}
```

### 6.2 新增 `packages/core/src/git/workspace.ts`

- `getWorkspaceStatus(options): Promise<WorkspaceStatus>`
  - `git status --porcelain=v1 -z -uall` 解析（`-uall` 把未跟踪目录展开到文件级，避免出现无法取差异的 `dir/` 条目）：`X`（索引）非空格且非 `?` → `staged`；`Y`（工作区）非空格或 `??` → `unstaged`；`R`/`C` 读取紧随其后的旧路径。
  - 冲突判定：`X`/`Y` 任一为 `U`，或 `AA`/`DD`；冲突文件**只进 `unstaged`**（未 `git add` 前不存在「已暂存」语义），状态为 `conflicted`。
  - 统计：`git diff --numstat -z`（unstaged 中已跟踪文件）与 `git diff --cached --numstat -z`（staged）各一次；`-`（二进制）→ `binary: true`、统计为 0。
  - 未跟踪文件：`additions/deletions` 留空，列表不显示数字；首次打开差异后由面板回填。
  - 分支信息：`git rev-parse --verify --quiet HEAD` 判断 `hasCommits`；`git rev-parse --abbrev-ref --symbolic-full-name @{u}` 取 upstream（失败视为 null）；有 upstream 时用 `git rev-list --left-right --count HEAD...@{u}` 取 ahead/behind；`git remote` 取远程名。
- `getWorkspaceFileDiff(path, section: WorkspaceDiffSection, options): Promise<FileDiff>`
  - `unstaged` → `git diff -- <path>`
  - `staged` → `git diff --cached -- <path>`
  - 未跟踪 → 读文件合成「全新增」差异：超过 1 MB 或含 NUL 字节时返回 `lines: []`、`binary`/`truncated` 标记，前端给提示。
  - 所有入参先 `assertRepoRelativePath`。
- 新增 `FileDiff` 可选字段：`binary?: boolean`、`truncated?: boolean`。

### 6.3 操作原语（`staging.ts` / `remote.ts`）

- `unstage(paths, options)`：先 `git rev-parse --verify --quiet HEAD` 判断有没有 HEAD；有 → `git reset HEAD --`；无（空仓库）→ `git rm --cached -r --`。**不使用 `git restore`（2.23+）**，兼容最低 2.20。
- `discardFiles(paths, options)`：逐路径按**实时** `git status` 分类：
  - 已跟踪且工作区有改动 → `git checkout -- <path>`（恢复到索引版本，只丢弃未暂存改动）。
  - 未跟踪 → `git clean -f -- <path>`（只删文件，不加 `-d`/`-x`）。
  - 路径已不存在或无改动 → 视为成功（幂等）。
- `createCommit({ subject, body?, amend? }, options): Promise<string>`：`git commit -m <subject> [-m <body>] [--amend]`，成功后用 `git rev-parse HEAD` 返回新提交哈希；`subject.trim()` 为空直接抛错。
- `push(options, remote = 'origin', branch?, setUpstream = false)`：新增可选 `setUpstream`，为真时参数为 `git push -u <remote> <branch>`；现有调用不受影响。

### 6.4 命令兼容性

| 用途 | 命令 | 最低版本 |
| --- | --- | --- |
| 状态 | `status --porcelain=v1 -z` | 2.20 |
| 统计 | `diff --numstat -z` / `diff --cached --numstat -z` | 2.20 |
| 暂存 | `add -A` / `add -- <paths>` | 2.20 |
| 取消暂存 | `reset HEAD --`，空仓库回退 `rm --cached -r` | 2.20 |
| 丢弃 | `checkout --` / `clean -f --` | 2.20 |
| 提交 | `commit -m` / `commit --amend` | 2.20 |
| 推送 | `push` / `push -u` | 2.20 |

## 7. service 设计

新增路由（`packages/openchamber/service/main.ts` 的 `switch (path)`）：

| 路由 | 入参 | 执行 | 返回 |
| --- | --- | --- | --- |
| `/git-workspace-status` | `directory` | 同步 | `WorkspaceStatus` |
| `/git-workspace-diff` | `directory, path, section（staged\|unstaged\|untracked）` | 同步 | `FileDiff` |
| `/git-stage` | `directory, paths[]` | 同步，复用 `add` | `{ success, status }` |
| `/git-unstage` | `directory, paths[]` | 同步，复用 `unstage` | `{ success, status }` |
| `/git-discard` | `directory, paths[]` | 同步，复用 `discardFiles` | `{ success, status }` |
| `/git-commit` | `directory, subject, body?, amend?` | 后台任务（202 + jobId） | job 结果 `{ hash }` |
| `/git-push` | `directory, remote?, branch?, setUpstream?` | 后台任务（202 + jobId） | 无结果 |

约定：

- 三个变更路由成功后**顺带返回最新 `status`**，面板无需再发一次请求即可重绘列表与计数。
- `/git-commit` 走 `startJob`：pre-commit 钩子可能运行几分钟，超过宿主 20 秒普通请求上限。job 失败时 `error` 带 git stderr。
- `/git-push` 保持 202 语义，新增可选参数；不传时行为与现在完全一致（`git push origin`）。
- 路径参数只接受仓库相对路径；`paths` 为空数组时直接返回成功（幂等）。
- 校验 `subject` 非空；`amend` 在 `hasCommits === false` 时由面板禁用，服务端仍会由 git 报错兜底。

面板侧 `packages/openchamber/panel/service.ts`：

- 新增 `getWorkspaceStatus`、`getWorkspaceDiff`、`stageFiles`、`unstageFiles`、`discardFiles`、`createCommit`。
- `runJob` 扩展为 `runJob<T>(path, body): Promise<T | undefined>`，读取 `/git-job-status` 完成时的 `result`（当前实现丢弃了该字段），提交任务据此拿到 `hash`。
- `push` 增加可选的 `{ remote, branch, setUpstream }` 透传。

## 8. 面板设计

### 8.1 状态（`state.ts`）

```ts
export interface WorkspaceEntryRef {
  path: string;
  section: WorkspaceSection;
}

export interface PanelState {
  // …现有字段不变…
  view: 'history' | 'workspace';
  workspace: {
    status: WorkspaceStatus | null;
    loading: boolean;
    selected: WorkspaceEntryRef | null;
    diff: FileDiff | null;
    diffLoading: boolean;
    form: { subject: string; body: string; amend: boolean };
    busy: boolean; // 暂存/丢弃/提交/推送进行中
  };
}
```

- `view` 初始值：首次加载时按「有改动 → workspace，否则 history」决定；同一会话内记住用户最后选择；重载后重新按规则计算（Q11 的「会话内记忆」指不因视图切换而重置）。
- 切换目录（`render()` 重建）时重置 `workspace` 切片。
- 历史视图字段（`diffs`、`selectedCommit`、`selectedCommits`）不被工作区触碰。

### 8.2 组件（`packages/openchamber/panel/components/`）

| 组件 | 职责 |
| --- | --- |
| `view-nav.ts` | 渲染「本地更改 / 所有提交」两项、选中态、徽标（去重文件数）；回调切换 `view` |
| `workspace-view.ts` | 中栏编排：两个文件列表 + 提交表单 + 轮询生命周期 + 选中/推进逻辑 |
| `workspace-file-list.ts` | 单侧列表：标题栏（计数 + 全部暂存/全部取消暂存）、目录树/平铺行、状态徽标、行内 `+`/`−`、右键菜单入口 |
| `commit-form.ts` | Subject/Description/Amend/两按钮；禁用规则；`Cmd/Ctrl+Enter` |
| `workspace-diff-preview.ts` | 右栏预览：标题（状态徽标 + 路径 + section 标签 + 统计）、并排/统一切换、换行、空态 |
| `workspace-context-menu.ts` | 工作区专用菜单项（暂存/取消暂存/丢弃/显示差异/复制路径/打开文件） |

`components/index.ts` 同步导出新组件。

`main.ts` 负责编排（组件只管自己那块）：

- 在 `.gm-pane-branch` 内先挂 `view-nav`，再把现有分支面板放进其下方的容器；`view-nav` 的回调切换 `state.view` 并通知工作区视图启停轮询。
- 中栏同时创建 `commit-list` 与 `workspace-view`，用 `hidden` 互斥切换，避免来回重建丢失滚动与选中。
- 提交成功后的历史刷新由 `main.ts` 注入回调（`loadBranches()` + 按当前过滤重载提交），顶栏进度条句柄 `progress` 也由 `main.ts` 注入。

明确**不**重构 `file-diff.ts` / `file-tree.ts`：两者被 32 KB 的 `file-diff.test.ts` 覆盖，工作区需要的是「同样能力、不同数据源与操作」，独立实现比改共享组件回归风险更低。视觉复用 `diff-lines.ts`、`diff-layout-toggle.ts`、`file-status.ts` 这些已有独立模块。

### 8.3 布局与交互

左栏（`.gm-pane-branch` 内，自上而下）：

```
本地更改  (2)        ← 选中态高亮，徽标为去重文件数，0 时隐藏
所有提交
[ 搜索框 ]
[ Worktrees / Branches / Remotes / Tags / Stashes 树 ]
```

- 点击「本地更改」：`view = 'workspace'`，立即拉一次状态，启动轮询。
- 点击「所有提交」：`view = 'history'`，恢复历史视图（选中提交与列表保持原样），停止轮询。
- 点击分支树中的分支：先切到 `history` 再走现有 `onBranchSelect` 逻辑。

中栏（`workspace-view`）：

```
┌ 未暂存 (3)                          [全部暂存]
│  ▾ src/
│    M  main.ts          +12 −3      [+]
│    ?  new-file.ts                  [+]
├──────────── 可拖动分隔条 ────────────
┌ 已暂存 (1)                         [全部取消暂存]
│    A  feature.ts       +40 −0      [−]
├──────────────────────────────────────
│ Subject                              │
│ Description（3 行，可展开）           │
│ [ ] Amend          [提交] [提交并推送] │
└──────────────────────────────────────
```

- 提交框固定在底部，不随列表滚动；列表区域独立滚动。
- 行内 `+`/`−` 悬停显示；点击触发对应操作并阻止冒泡（不改变选中，但操作后按 Q17 推进）。
- 操作进行中（`busy`）时行内按钮与区块「全部」按钮一并禁用，避免并发改索引。
- 行内状态徽标复用 `file-status.ts` 的 `getStatusClass/getStatusLabel`；未跟踪显示「未跟踪」，冲突显示「冲突」。
- `MM` 文件在另一侧列表项上显示小圆点 + `title`（「该文件同时有已暂存/未暂存改动」）。
- 未跟踪文件初始不显示 `+/−`（未知）；打开差异后回填并重绘该行。
- 空工作区：中栏空态图标（复用 `±` 记号）+「没有未提交的更改」+ 副文案；右栏保持提示态。
- 首屏加载：中栏显示骨架/加载文案，避免误判为空。

右栏（`workspace-diff-preview`）：

- 标题：`[状态徽标] 路径（old → new 时显示箭头）+ 「已暂存/未暂存」标签 + +N −M`
- 工具条：并排/统一（`createDiffLayoutToggle`）、换行、无放大按钮。
- 内容：`renderDiffLines` 复用；二进制显示「二进制文件，无法预览差异」；截断显示「文件过大，仅显示摘要」。
- 未选中：显示「选择文件查看差异」+ 工作区已知统计合计；存在未知统计的未跟踪文件时附 `+?`。

### 8.4 选中与推进

1. 进入视图：优先选第一个未暂存文件；没有则第一个已暂存文件；都没有 → `selected = null`。轮询刷新时若当前选中项仍存在则保持不动；已被外部操作移走（无法在当前列表中匹配）则按第 2 条推进。
2. 暂存/取消/丢弃成功后：从**被操作列表**中取该文件之后的下一个（按当前树顺序）；到末尾则从头取；列表空则切另一侧第一个；都空则清空。
3. 选中变化才请求差异；请求带序号，落后响应丢弃（防抖/防串台）。
4. 列表支持 `↑/↓/Home/End` 移动并即时预览（复用 `file-diff` 的键盘模式）。

### 8.5 提交表单

- Subject：单行输入，`maxlength` 不设硬上限，但 `trim()` 后为空禁用提交。
- Description：`textarea`，默认 3 行，失焦或内容超过 3 行时自动增高，最多 8 行后内部滚动。
- Amend：勾选后提示「将改写最近一次提交」；`hasCommits === false` 时禁用。
- 按钮：`提交` 与 `提交并推送`；禁用条件为「无已暂存改动且未勾 Amend」「Subject 为空」「busy」。
- `Cmd/Ctrl+Enter`：仅绑定在 Subject/Description 上，等价点击 `提交`。
- 成功后清空表单、`amend = false`、刷新状态与历史；失败保留全部内容。

### 8.6 提交与推送时序

1. 点击「提交」：`/git-commit` 任务开始 → 顶栏进度条（`main.ts` 注入的 `progress` 句柄）→ 成功拿到 `hash`。
2. 「提交并推送」：提交成功后判断 `status.upstream`：
   - 有 upstream：直接 `/git-push`（job），带当前 `remote/branch`。
   - 无 upstream：弹确认框「设置 upstream 到 `<remote>/<branch>` 并推送？」，确认后 `/git-push` 带 `setUpstream: true`；取消则只保留提交，提示「已提交，未推送」。
   - 没有配置任何远程：直接报错「未配置远程仓库」，不弹 upstream 确认。
3. 推送失败（非快进/权限/网络）：错误弹窗，文案提示「先拉取再推送」；提交不回滚。
4. 提交成功：刷新工作区状态、`loadBranches()`、按当前过滤重载提交列表；推送成功：再刷一次状态以更新 ahead/behind。

### 8.7 轮询

- 条件：`view === 'workspace'` 且 `document.visibilityState === 'visible'` 且没有正在进行的请求。
- 间隔：3000 ms（常量 `WORKSPACE_POLL_INTERVAL_MS`）。
- 立即刷新：进入视图、`window.focus`（500 ms 去抖）、任一变更操作返回后、提交/推送完成后、目录切换后。
- 停止：切到历史视图、`dispose`、页面不可见时暂停（可见后恢复并立即刷一次）。
- 防串台：请求序号；只应用最新一次结果。
- 轮询失败：静默重试（不弹 toast），连续 3 次失败后在列表顶部显示「状态刷新失败」条并提供手动重试；恢复后自动消失。

### 8.8 i18n 与样式

新增 key（12 种语言全部补齐，`i18n.test.ts` 会强制 key 全等）：

| key | en |
| --- | --- |
| `workspace.localChanges` | Local Changes |
| `workspace.allCommits` | All Commits |
| `workspace.unstaged` | Unstaged |
| `workspace.staged` | Staged |
| `workspace.stageAll` | Stage All |
| `workspace.unstageAll` | Unstage All |
| `workspace.stage` | Stage |
| `workspace.unstage` | Unstage |
| `workspace.discard` | Discard Changes |
| `workspace.discardTrackedConfirm` | Discard changes in {path}? |
| `workspace.discardUntrackedConfirm` | Delete untracked file {path}? This cannot be undone. |
| `workspace.commitSubject` | Commit subject |
| `workspace.commitDescription` | Description |
| `workspace.amend` | Amend |
| `workspace.amendWarning` | This rewrites the latest commit |
| `workspace.commit` | Commit |
| `workspace.commitAndPush` | Commit & Push |
| `workspace.commitSuccess` | Committed {hash} |
| `workspace.pushSuccess` | Pushed to {upstream} |
| `workspace.pushFailed` | Commit succeeded, push failed |
| `workspace.noUpstreamTitle` | No upstream branch |
| `workspace.noUpstreamBody` | Set upstream to {target} and push? |
| `workspace.noRemotes` | No remote repository configured |
| `workspace.pushRejected` | Push rejected; pull first, then push again |
| `workspace.conflictBadge` | Conflict |
| `workspace.conflictStageHint` | Staging marks the conflict as resolved |
| `workspace.untracked` | Untracked |
| `workspace.bothSides` | Also has changes on the other side |
| `workspace.selectFile` | Select a file to view its diff |
| `workspace.cleanTitle` | No uncommitted changes |
| `workspace.cleanBody` | Working tree is clean |
| `workspace.refreshFailed` | Failed to refresh status |
| `workspace.retry` | Retry |
| `workspace.binary` | Binary file |
| `workspace.truncated` | File too large to preview |
| `workspace.hookFailed` | Commit failed |

样式新增 `gm-view-nav`、`gm-workspace`、`gm-workspace-section`、`gm-workspace-file`、`gm-commit-form`、`gm-workspace-empty` 等类，颜色全部走现有 `--gm-*` 变量，保持明暗主题一致。

## 9. 边界与错误处理

| 场景 | 期望行为 |
| --- | --- |
| 空仓库（无 HEAD） | 状态正常；已暂存差异按空树比较；取消暂存走 `rm --cached`；Amend 禁用 |
| 同一文件 `MM` | 两侧都出现，各自 diff 正确，互标「另一侧也有改动」 |
| 未跟踪 | 全新增 diff；丢弃=删除，强确认；初始无行数 |
| 二进制 | 列表 `binary` 徽标；右栏提示不可预览 |
| 文件 > 1 MB | 不读内容，返回 `truncated`，右栏提示 |
| 冲突 | 徽标「冲突」；允许暂存并提示「标记为已解决」；diff 显示冲突标记 |
| 提交钩子失败 | 弹窗展示 stderr 尾部 10 行；表单保留；`busy` 复位 |
| 非快进推送 | 弹窗 + 提示先拉取；不 force、不自动 pull |
| 无 upstream | 确认后 `push -u`；取消则提示已提交未推送 |
| 无远程仓库 | 直接报「未配置远程仓库」 |
| 路径在操作前被外部删除 | 丢弃幂等成功；暂存/取消失败则 toast 并立即刷新状态 |
| 轮询连续失败 | 顶部错误条 + 手动重试，恢复后自动消失 |
| 超大未暂存列表（数千文件） | 只渲染树，不做行级 diff；选中才取差异 |
| 子模块变更 | 作为 modified 显示；暂存用 `git add`；diff 可能为空，右栏提示 |

## 10. 测试计划

### 10.1 core

- `workspace.test.ts`：`MM` 双侧拆分、`??`、`A `、`D `、`R `（含 oldPath）、冲突组合、空仓库 `hasCommits=false`、无 upstream、ahead/behind、二进制 numstat、未跟踪无统计。
- `diff` 扩展：`getWorkspaceFileDiff` 的 staged/unstaged/untracked 三条路径、超限截断、二进制。
- `staging` 扩展：`createCommit` 的 subject/body/amend 参数拼装（mock `gitExecStrict` 断言参数数组）；`unstage` 的空仓库回退分支。
- `remote` 扩展：`push` 带 `setUpstream` 生成 `push -u origin <branch>`。

### 10.2 service

- 新增 `packages/openchamber/service/__tests__/routes-workspace.test.ts`，沿用 `routes-commit.test.ts` 的临时仓库 + `call()` 模式：
  - status → stage → status → unstage → status 全链路。
  - discard 已跟踪与未跟踪两种分类。
  - commit 任务：成功返回 `{ hash }`；空 subject 报错；钩子失败把 stderr 带进 `error`。
  - push 任务：无 upstream 失败、带 `setUpstream` 成功（本地 bare 远端）。

### 10.3 panel

- `workspace-view.test.ts`：双列表渲染与计数、空态、选中默认值、操作后推进、MM 徽标、轮询开关（fake timers）、串台响应丢弃。
- `workspace-file-list.test.ts`：行内 `+`/`−` 调服务且阻止冒泡、区块「全部」按钮、键盘导航。
- `commit-form.test.ts`：禁用矩阵、`Cmd/Ctrl+Enter`、Amend 警告、成功后清空。
- `workspace-diff-preview.test.ts`：二进制/截断提示、section 标签、布局切换。
- `view-nav.test.ts`：切换视图、徽标去重与隐藏、分支点击切回历史。
- `state.test.ts` 补充 `view`/`workspace` 初始值与重置。
- `service.test.ts` 补充新方法与 `runJob<T>` 的 result 透传。
- `i18n.test.ts` 现有全等断言自动覆盖新 key。

### 10.4 黑盒

- 新增场景到 `service/__test-blackbox__/service.scenarios.test.mjs`：临时仓库 → `git-workspace-status` → `git-stage` → `git-commit` → 对本地 bare 仓库 `git-push`；断言状态、commit 存在、远端收到分支。
- 不访问真实 GitHub/GitLab。

### 10.5 手动验收

按第 2 节 8 条逐条验证，Windows 必测，Linux/macOS 至少验证路径与换行。

## 11. 文档与发布

- `docs/git-module-feature.md` 2.3 表格：暂存/取消暂存/提交 → ✅；新增「提交并推送」「丢弃更改」行；2.1/2.4 中与工作区相关的状态同步。
- `CHANGELOG.md` 的 Unreleased 段落增加条目（中文，沿用现有格式）。
- 版本号不在本功能 PR 内改动，按 `AGENTS.md` 发版流程单独处理。
- 不新增依赖，不改 CI 配置。

## 12. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 轮询成本（每轮 5–7 个 git 调用） | 大仓库卡顿 | 3 秒 + 跳过在途 + 可见性判断；后续可拆成「仅状态」轻量轮询 |
| 未跟踪文件统计缺失 | 列表数字不完整 | 首次打开差异后回填，总计标注未知 |
| `git clean -f` 删除不可恢复 | 数据丢失 | 强确认文案；只对实时状态里确实是 `??` 的路径执行 |
| 提交任务超时 | 长钩子 | 走 job（10 分钟上限），进度条可感知 |
| `push -u` 首次推送失败（远端有分叉） | 用户困惑 | 错误弹窗 + 提示先拉取；不 force |
| 新组件与历史视图视觉漂移 | 观感不一致 | 复用 `diff-lines`、`file-status`、`--gm-*` 变量，评审时并排比对 |

## 13. 待确认

无。本文档的所有开放决策已在评审过程中收敛（见第 4 节）。
