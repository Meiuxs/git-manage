**语言**: **简体中文** · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

一款跨平台的 Git 图形化管理工具，同时提供 [OpenChamber](https://docs.openchamber.dev/sdk/) 扩展与 [VS Code 扩展](packages/vscode/README.md)。在交互设计上深度参考了 IntelliJ IDEA 的 Git 工具窗，让习惯 IDE 式 Git 工作流的开发者可以无缝上手，熟悉的分支管理、提交浏览与差异对比体验随处可用。官网：[meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## 功能特性

- **分支管理**：本地与远程分支分组浏览、收藏常用分支，支持新建、重命名、切换、删除与分支比较；删除前自动记录分支位置，误删可从通知中一键还原；未合并分支会给出明确提醒，当前分支自动锁定防误操作
- **本地更改**：未暂存 / 已暂存分区管理，支持文件级暂存、取消暂存与丢弃；提交表单支持 Amend、提交与提交并推送，无 upstream 时可确认后自动设置
- **提交历史**：提交列表与提交图、提交详情查看，支持 cherry-pick、revert、reset、stash 等常用提交操作
- **差异对比**：文件级与提交级差异，支持并排 / 统一视图、自动换行与大窗口查看，并可查看文件历史
- **智能过滤**：大小写、正则、分支、作者、日期、路径等多条件组合过滤，路径支持 IDEA 风格的树形多选
- **多项目与 Worktrees**：在左栏切换宿主已登记的其他 Git 项目；Worktrees 分组位于分支树顶部，支持新建、移除与清理失效项
- **多语言界面**：内置 12 种语言，覆盖中文、英语、日语、韩语、德语、法语等主流语种，界面文案与日期格式随系统语言自动切换，详见 [多语言说明](packages/openchamber/I18N.md)

![Git Manager 页面截图](docs/images/panel.png)

## 安装

在 OpenChamber 的 **设置 → 扩展** 中安装，支持三种方式。安装完成后，在左侧栏的**页面**分区打开 Git Manager（它是全屏页面，不占用右侧上下文面板）；首次使用前需要在同一页面批准扩展的本地服务，扩展通过它执行 git 命令；未批准时页面会提示「本地服务未启用」。

### 1. 从 ZIP 安装

下载对应版本的 `git-manager-<version>.zip`（见 [Releases](https://github.com/Meiuxs/git-manage/releases)），在设置中选择该 zip 文件，或直接拖入安装区域。

### 2. 从文件夹安装

适用于本地开发：先用开发模式启动构建监听，代码改动会自动重建产物。

```sh
pnpm install
pnpm dev        # 监听源码变化，自动输出到 packages/openchamber/dist
```

安装时选择 `packages/openchamber` 目录。宿主只加载 `dist/` 下已构建的文件，源码分支没有这些产物，安装会被当作清单无效拒绝。

若只需一次性构建（不监听）：

```sh
pnpm build
```

> 本机未全局安装 `pnpm` 时，把上述命令中的 `pnpm` 换成 `corepack pnpm`（`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`）。

### 3. 从 Git URL 安装

直接填入仓库地址，宿主会浅克隆后再安装（同样要求仓库中已包含构建产物）：

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` 是发布流程生成的分支，只包含 `package.json` 与 `dist/`。

> 说明：扩展的页面与服务为打包后的产物，不随源码分支提交，因此源码分支无法直接安装。发布仅从主分支（`main`）产出；`dev` 为开发测试分支，功能分支不发布。

## VS Code 扩展

VS Code 版提供侧边栏分支 / 提交视图与底部完整面板（含控制台、Worktrees 页签）。在 VS Code 扩展面板搜索 `thlg.git-manager-vscode` 安装，或从 [Releases](https://github.com/Meiuxs/git-manage/releases) 下载 `git-manager-vscode-<version>.vsix` 后通过「从 VSIX 安装」加载。详细功能、命令与使用说明见 [VS Code 扩展说明](packages/vscode/README.md)。

## 未来规划

- 让专业的 Git 可视化能力不再绑定于某一款编辑器，任何环境下都能获得顺手的分支与提交管理体验
- 核心能力独立沉淀，已支持 OpenChamber 与 VS Code，并继续扩展到更多平台
- 以成熟 IDE 为标杆，持续打磨交互细节，让每一次点击都符合直觉
- 开源共建，欢迎关注与参与

## 致谢

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community)，其 Git 工具窗的设计与实现是本项目最重要的参考（Apache 2.0 许可）
- [DetachHead/rebased](https://github.com/DetachHead/rebased)，Git 管理面板功能的重要参考

> **商标声明**：IntelliJ IDEA 是 JetBrains s.r.o. 的注册商标。本项目与 JetBrains 无隶属、赞助或认可关系，文中提及仅用于描述交互参考对象。

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源，Copyright 2026 GuoChen-thlg。
