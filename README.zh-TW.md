**語言**: [简体中文](README.md) · **繁體中文** · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

一款跨平台的 Git 圖形化管理工具，同時提供 [OpenChamber](https://docs.openchamber.dev/sdk/) 與 [VS Code](packages/vscode/README.md) 擴充功能。在互動設計上深度參考了 IntelliJ IDEA 的 Git 工具窗，讓習慣 IDE 式 Git 工作流的開發者可以無縫上手，熟悉的分支管理、提交瀏覽與差異對比體驗隨處可用。官網：[meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## 功能特性

- **分支管理**：本機與遠端分支分組瀏覽、收藏常用分支，支援新建、重新命名、切換、刪除與分支比較；刪除前自動記錄分支位置，誤刪可從通知中一鍵還原；未合併分支會給出明確提醒，目前分支自動鎖定防誤操作
- **本機變更**：未暫存 / 已暫存分區管理，支援檔案層級暫存、取消暫存與捨棄；提交表單支援 Amend、提交與提交並推送，沒有 upstream 時可確認後自動設定
- **提交歷史**：提交列表與提交圖、提交詳情查看，支援 cherry-pick、revert、reset、stash 等常用提交操作
- **差異對比**：檔案級與提交級差異，支援並排 / 統一檢視、自動換行、大視窗檢視與檔案歷程
- **智慧過濾**：大小寫、正則、分支、作者、日期、路徑等多條件組合過濾，路徑支援 IDEA 風格的樹狀多選
- **多專案與 Worktrees**：在左欄切換宿主已登記的其他 Git 專案；Worktrees 分組位於分支樹頂部，支援新建、移除與清理失效項目
- **多語言介面**：內建 12 種語言，涵蓋中文、英語、日語、韓語、德語、法語等主流語種，介面文案與日期格式會隨系統語言自動切換，詳見 [多語言說明](packages/openchamber/I18N.md)

![頁面截圖](docs/images/panel.png)

## 安裝

在 OpenChamber 的 **設定 → 擴充功能** 中安裝，支援三種方式。安裝完成後，在左側欄的**頁面**分區開啟 Git Manager（它是全螢幕頁面，不佔用右側內容面板）；首次使用前需要在同一頁面核准擴充功能的本機服務，擴充功能透過它執行 git 指令；未核准時頁面會提示「本機服務未啟用」。

### 1. 從 ZIP 安裝

下載對應版本的 `git-manager-<version>.zip`（見 [Releases](https://github.com/Meiuxs/git-manage/releases)），在設定中選擇該 zip 檔，或直接拖入安裝區域。

### 2. 從資料夾安裝

適用於本機開發：先用開發模式啟動建置監聽，程式碼變更會自動重建產物。

```sh
pnpm install
pnpm dev        # 監聽原始碼變化，自動輸出到 packages/openchamber/dist
```

安裝時選擇 `packages/openchamber` 目錄。宿主只載入 `dist/` 下已建置的檔案，原始碼分支沒有這些產物，安裝會被視為清單無效而拒絕。

若只需一次性建置（不監聽）：

```sh
pnpm build
```

> 若本機未全域安裝 `pnpm`，請把上述指令中的 `pnpm` 換成 `corepack pnpm`（`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`）。

### 3. 從 Git URL 安裝

直接填入倉庫位址，宿主會淺層複製後再安裝（同樣要求倉庫中已包含建置產物）：

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` 是發布流程產生的分支，只包含 `package.json` 與 `dist/`。

> 說明：擴充功能的頁面與服務為封裝後的產物，不隨原始碼分支提交，因此原始碼分支無法直接安裝。發布僅從主分支（`main`）產出；`dev` 為開發測試分支，功能分支不發布。

## VS Code 擴充功能

VS Code 版提供側邊欄分支 / 提交檢視與底部完整面板（含主控台、Worktrees 頁籤）。在 VS Code 擴充功能面板搜尋 `thlg.git-manager-vscode` 安裝，或從 [Releases](https://github.com/Meiuxs/git-manage/releases) 下載 `git-manager-vscode-<version>.vsix` 後透過「從 VSIX 安裝」載入。詳細功能、命令與使用說明見 [VS Code 擴充功能說明](packages/vscode/README.md)。

## 未來規劃

- 讓專業的 Git 視覺化能力不再綁定於某一款編輯器，任何環境下都能獲得順手的分支與提交管理體驗
- 核心能力獨立沉澱，已支援 OpenChamber 與 VS Code，並繼續擴展到更多平台
- 以成熟 IDE 為標竿，持續打磨互動細節，讓每一次點擊都符合直覺
- 開源共建，歡迎關注與參與

## 致謝

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community)，其 Git 工具窗的設計與實作是本專案最重要的參考（Apache 2.0 授權）
- [DetachHead/rebased](https://github.com/DetachHead/rebased)，Git 管理面板功能的重要參考

> **商標聲明**：IntelliJ IDEA 是 JetBrains s.r.o. 的註冊商標。本專案與 JetBrains 無隸屬、贊助或認可關係，文中提及僅用於描述互動參考對象。

## 授權條款

本專案基於 [Apache License 2.0](LICENSE) 開源，Copyright 2026 GuoChen-thlg。
