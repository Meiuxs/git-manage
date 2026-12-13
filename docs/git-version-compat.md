# git 版本兼容性（统信 UOS / git 2.20.1）

> 结论：**兼容**。全量命令在 git 2.20.1 下只剩一项硬性阻断（`branch --show-current`，2.22 才引入），已修复；另发现两处与版本无关但会静默失效的问题，一并修掉。
>
> 验证方式：下载真实 `PortableGit-2.20.1` 二进制，在临时仓库上逐条执行本项目实际发出的 git 命令（73 条命令变体）+ 走 core 公开 API 的端到端检查（36 项）。

## 1. 最低版本要求

| 功能 | 实际命令 | 最低 git |
|------|----------|----------|
| 读取当前分支 | `symbolic-ref --short HEAD`（本次替换） | 1.x |
| ~~读取当前分支~~ | ~~`branch --show-current`~~ | ~~2.22~~ |
| 暂存 | `stash push -m` | 2.13 |
| 分支列表格式 | `branch --format=…` / `branch --list --format` | 2.13 |
| worktree | `worktree list --porcelain` / `add` / `remove` / `prune` | 2.7（remove 需 2.17） |
| 改写非 HEAD 提交 | `rebase -i` + `GIT_SEQUENCE_EDITOR` | 2.2 |
| 远程地址 | `remote get-url [--push]` | 2.7 |
| 状态/日志/差异/冲突 | `status --porcelain=v1`、`log --format`、`diff`、`show :2:` | 1.7 之前 |
| 未推送/未拉取计数 | `rev-list --count A..B`（本次替换） | 1.x |

因此 `MIN_GIT_VERSION = 2.20.0`（见 `packages/core/src/git/version.ts`）。UOS 自带 2.20.1 满足要求。

## 2. 实测结果（git 2.20.1.windows.1）

修复前跑 73 条命令变体，与 git 2.55 对比只有一处版本差异：

| 命令 | 2.20.1 | 2.55 | 说明 |
|------|--------|------|------|
| `branch --show-current` | ❌ `unknown option` | ✅ | 本次改为 `symbolic-ref --short HEAD` |
| `log --oneline … \| wc -l \| tr -d ' '` | ❌ | ❌ | 与版本无关：`execFile` 不走 shell，管道被当成路径；已改 `rev-list --count` |
| 其余 71 条（分支/日志/差异/暂存/worktree/rebase -i/stash/remote…） | ✅ | ✅ | 行为一致 |

端到端（把 PATH 指向 2.20.1，直接调用 core API）：35/36 通过，唯一失败项是 `push` 被拒（历史被 reword 改写后的 non-fast-forward，属正确行为）。

## 3. 本次适配内容

| 文件 | 改动 |
|------|------|
| `packages/core/src/git/current-branch.ts`（新增） | `resolveCurrentBranch()`：用 `symbolic-ref --short HEAD`，未出生分支返回分支名、分离 HEAD 返回 `HEAD` |
| `packages/core/src/git/branches.ts` | `getCurrentBranch` 改用上面的实现；未推送/未拉取计数改 `rev-list --count` |
| `packages/core/src/git/staging.ts` | 内部 `getCurrentBranchName` 复用同一实现 |
| `packages/core/src/git/remote.ts` | `setBranchUpstream` 改用安全实现；`getRemoteInfo` 不再解析 `remote show` 的本地化英文（"Fetch URL:"），改 `remote get-url [--push]` |
| `packages/core/src/git/executor.ts` | 统一附加 `-c core.quotepath=false`（中文文件名不再变成 `\344\270\255`）；日志仍记录原始命令 |
| `packages/core/src/git/commit-edit.ts` | `GIT_SEQUENCE_EDITOR` / `GIT_EDITOR` 改为 `"<node>" "<脚本>"`：Windows 下裸路径会被 shell 吃掉反斜杠，且不再依赖 PATH 中的 `node` |
| `packages/core/src/git/version.ts`（新增） | 版本解析/比较、`getGitVersion()`、`MIN_GIT_VERSION` |
| `packages/core/src/git/paths.ts`（新增） | NUL 切分、git C 风格路径反转义、patch 分节 |
| `packages/core/src/git/diff.ts` | patch 与 `--numstat -z` 并行取：路径以 numstat 为准（`diff --git` 头部在路径含空格时不可无歧义切分），行数仍按 patch 统计 |
| `packages/core/src/git/log.ts` | blame 改用 `--line-porcelain` 逐块解析（`git blame` 本就不支持 `--format`，原实现一直返回空）；`getCommitRange`/`showCommit` 改数组传参 |
| `packages/core/src/git/conflict.ts` | 冲突列表、`checkout --ours/--theirs`、`add`、`show :2:/:3:` 全部改数组或 `-z` |
| `packages/core/src/git/staging.ts` | 状态改 `status --porcelain=v1 -z`（含重命名条目处理）；`add`/`unstage`/`discard` 改数组传参 |
| `packages/core/src/index.ts` | 导出上述能力 |
| `packages/openchamber/service/main.ts` | 新增 `/git-version` 路由；启动时校验版本并告警 |
| `packages/vscode/src/extension.ts` | 激活时校验 git 版本，过低弹警告 |
| `packages/core/src/__tests__/git220-compat.test.ts`（新增） | 版本解析、当前分支三种形态、禁止 `show-current`、计数不得使用 shell 管道 |
| `packages/openchamber/service/__tests__/routes-query.test.ts` | `/git-version` 路由用例 |

## 4. 复现方式

```bash
# 真实 2.20.1 二进制（Windows 版，仅用于验证选项支持）
# 解压后把 ...\PortableGit\cmd 放到 PATH 最前，然后：
node D:\Code\.git2201\check\e2e.mjs        # 2.20.1
node D:\Code\.git2201\check\e2e.mjs 255    # 本机 2.55

# 单元测试
npx vitest run packages/core/src/__tests__/git220-compat.test.ts
npx vitest run packages/openchamber/service
```

## 5. 路径与配置健壮性（原「剩余风险」，已修复）

| 问题 | 修复 |
|------|------|
| `status --porcelain` 未用 `-z`，含空格/中文的路径被转义或加引号 | 改 `status --porcelain=v1 -z` + NUL 解析，重命名条目按「新路径在首项、旧路径在次项」处理 |
| `diff --name-only` 输出被转义 | 分支差异、冲突列表改 `--name-only -z` |
| `add` / `reset --` / `checkout --` / `blame` 用字符串拼路径，含空格会被拆成多个参数 | 全部改数组传参（保留参数边界，不经 shell） |
| `diff --git` 头部路径含空格时形如 `a/a b.txt b/a b.txt`，无法切分 | 路径改以 `--numstat -z` 为准，patch 只负责逐行内容 |
| `git blame --format=…` 不存在的选项，导致 blame 恒返回空 | 改 `--line-porcelain` 解析 author / author-mail / author-time / summary / 内容行 |
| 交互式 rebase 按 `pick <7位>` 匹配，`core.abbrev`、`rebase.abbreviateCommands`、`rebase.instructionFormat` 一改就静默失效 | 强制 `-c core.abbrev=40 -c rebase.abbreviateCommands=false`，脚本按「哈希前缀」匹配并兼容 `p`/`fixup` 等动作缩写 |

回归用例：`packages/core/src/__tests__/paths-compat.test.ts`（12 项），覆盖空格/中文文件名、重命名、blame、
以及 `core.abbrev=4` + `rebase.abbreviateCommands=true` + `rebase.instructionFormat=%s` 下的 reword/drop。

## 6. 验证结果

| 套件 | 结果 |
|------|------|
| `packages/core` 单测 | 90 通过 / 1 失败（`getRepositoryRoot` 的 Windows 盘符大小写，既有问题） |
| `packages/openchamber/service` | 96 通过 / 0 失败 |
| `packages/vscode` 类型检查 | 通过 |
| core 类型检查 `tsc --noEmit` | 通过 |
| 全量 `vitest run` | 480 通过 / 4 失败（3 个面板 Kit 用例缺 `@openchamber/sdk`、1 个盘符大小写；均为环境/既有问题） |
| git 2.20.1 端到端 | 40/41 通过，唯一失败是改写历史后 `push` 被拒（正确行为） |
