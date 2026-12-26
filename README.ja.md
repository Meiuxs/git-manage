**言語**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · **日本語** · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

[OpenChamber](https://docs.openchamber.dev/sdk/) と [VS Code](packages/vscode/README.md) の拡張として提供されるクロスプラットフォームの Git グラフィカル管理ツールです。UI は IntelliJ IDEA の Git ツールウィンドウを忠実に参考にしており、IDE 流の Git ワークフローに慣れた開発者が、どこでも使い慣れたブランチ管理・コミット閲覧・差分比較をそのまま利用できます。ウェブサイト: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## 機能

- **ブランチ管理**: ローカルとリモートのブランチをグループ表示で閲覧し、よく使うものをお気に入り登録。作成・名前変更・切り替え・削除・比較に対応します。削除前にブランチの位置を記録するため、誤って削除しても通知からすぐに元に戻せます。未マージのブランチは明確に表示され、現在のブランチは誤操作防止のためロックされます
- **ローカルの変更**: 未ステージ / ステージ済みを分けて表示し、ファイル単位のステージ・アンステージ・破棄に対応。コミットフォームは Amend・コミット・コミットしてプッシュをサポートし、upstream がない場合は確認後に自動設定できます
- **コミット履歴**: グラフ付きのコミット一覧とコミット詳細、cherry-pick・revert・reset・stash などの主要操作に対応
- **差分比較**: ファイル単位・コミット単位の差分表示、並べて表示 / 統合表示、行折り返し、大ウィンドウ表示、ファイル履歴に対応
- **スマートフィルタ**: 大文字小文字、正規表現、ブランチ、作成者、日付、パスを組み合わせて絞り込み。パスは IDEA スタイルのツリー複数選択に対応
- **複数プロジェクトと Worktrees**: 左ペインからホストに登録された他の Git プロジェクトへ切り替え。Worktrees グループはブランチツリーの先頭にあり、作成・削除・古い項目の整理に対応
- **多言語 UI**: 中国語・英語・日本語・韓国語・ドイツ語・フランス語など 12 言語を内蔵。UI 文言と日付書式はシステム言語に自動で追従します。詳細は [i18n の説明](packages/openchamber/I18N.md) を参照

![ページのスクリーンショット](docs/images/panel.png)

## インストール

OpenChamber の **設定 → 拡張機能** からインストールします。3 つの方法に対応しています。インストール後、左サイドバーの**ページ**セクションから Git Manager を開きます（全画面ページで、右側のコンテキストパネルは使いません）。初回利用前に同じ画面で拡張機能のローカルサービスを承認してください。拡張機能はこれを通じて git を実行し、未承認の間はページに「ローカルサービスが有効になっていません」と表示されます。

### 1. ZIP からインストール

該当バージョンの `git-manager-<version>.zip` をダウンロードし（[Releases](https://github.com/Meiuxs/git-manage/releases) 参照）、設定で選択するかインストール領域にドロップします。

### 2. フォルダーからインストール

ローカル開発向けです。先に開発モードでビルド監視を起動すると、コード変更時に成果物が自動で再ビルドされます。

```sh
pnpm install
pnpm dev        # ソース変更を監視し packages/openchamber/dist に出力
```

インストール時に `packages/openchamber` フォルダーを選択します。ホストは `dist/` 配下のビルド済みファイルのみを読み込むため、成果物がないソースブランチは無効なマニフェストとして拒否されます。

一度だけビルドする場合（監視なし）:

```sh
pnpm build
```

> `pnpm` がグローバルにインストールされていない場合は、上記コマンドの `pnpm` を `corepack pnpm` に置き換えてください（`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`）。

### 3. Git URL からインストール

リポジトリの URL を入力すると、ホストが浅いクローンを行ってからインストールします（リポジトリにもビルド成果物が必要です）。

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` はリリースワークフローが生成するブランチで、`package.json` と `dist/` のみを含みます。

> 補足: 拡張機能のページとサービスはビルド成果物でありソースブランチにはコミットされないため、ソースブランチから直接インストールすることはできません。リリースは `main` からのみ生成され、`dev` は開発用ブランチ、機能ブランチはリリースされません。

## VS Code 拡張

VS Code 版はサイドバーのブランチ / コミットビューと、コンソール・Worktrees タブを含む下部のフルパネルを提供します。VS Code の拡張機能ビューで `thlg.git-manager-vscode` を検索してインストールするか、[Releases](https://github.com/Meiuxs/git-manage/releases) から `git-manager-vscode-<version>.vsix` をダウンロードして「VSIX からインストール」で読み込みます。詳細は [VS Code 拡張の README](packages/vscode/README.md) を参照してください。

## ロードマップ

- 高度な Git 可視化を特定のエディタに縛られないものにし、どの環境でも快適なブランチ・コミット操作を実現
- 中核機能を独立して磨き上げ、OpenChamber と VS Code に対応済み。今後もさらに多くのプラットフォームへ展開
- 成熟した IDE を基準にインタラクションの細部を磨き続け、すべてのクリックを直感的に
- オープンソースとして共同開発中。関心と参加を歓迎します

## 謝辞

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community) — Git ツールウィンドウの設計と実装は本プロジェクトにとって最も重要な参考です（Apache 2.0 ライセンス）
- [DetachHead/rebased](https://github.com/DetachHead/rebased) — Git 管理パネル機能の重要な参考です

> **商標に関する告知**: IntelliJ IDEA は JetBrains s.r.o. の登録商標です。本プロジェクトは JetBrains とは無関係であり、承認・スポンサー・後援のいずれも受けていません。言及は操作の参照対象を説明するためのみに用いています。

## ライセンス

本プロジェクトは [Apache License 2.0](LICENSE) で公開されています。Copyright 2026 GuoChen-thlg。
