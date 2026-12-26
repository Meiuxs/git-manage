**Language**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · **English** · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

A cross-platform graphical Git management tool, delivered as extensions for [OpenChamber](https://docs.openchamber.dev/sdk/) and [VS Code](packages/vscode/README.md). Its interaction design closely follows the Git tool window of IntelliJ IDEA, so developers used to an IDE-style Git workflow can get started seamlessly — familiar branch management, commit browsing, and diff comparison, everywhere. Website: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## Features

- **Branch management**: Browse local and remote branches in groups, star favorite branches; create, rename, switch, delete, and compare branches. The branch position is recorded before deletion, so an accidental delete can be undone directly from the notification. Unmerged branches are clearly flagged, and the current branch is locked to prevent mistakes
- **Local changes**: Separate unstaged and staged sections for staging, unstaging, and discarding individual files; the commit form supports Amend, Commit, and Commit & Push, with confirmation to set an upstream when none exists
- **Commit history**: Commit list with graph and commit details; common commit operations such as cherry-pick, revert, reset, and stash
- **Diff comparison**: File-level and commit-level diffs with side-by-side / unified views, line wrapping, a large window, and file history
- **Smart filtering**: Combine filters by case sensitivity, regex, branch, author, date, and path; paths support IDEA-style tree multi-select
- **Multi-project & Worktrees**: Switch between Git projects registered in the host from the left pane; the Worktrees group sits atop the branch tree with create, remove, and prune actions
- **Multilingual UI**: 12 built-in languages covering Chinese, English, Japanese, Korean, German, French, and more. UI text and date formats follow the system language automatically — see [i18n notes](packages/openchamber/I18N.md)

![Git Manager page screenshot](docs/images/panel.png)

## Installation

Install from **Settings → Extensions** in OpenChamber; three ways are supported. Once installed, open Git Manager from the **Pages** section of the left sidebar (it is a full-screen page and does not use the right-side context panel). Before first use, approve the extension's local service on the same page — the extension runs git through it, and the page shows "local service is not enabled" until you do.

### 1. From a ZIP

Download the matching `git-manager-<version>.zip` (see [Releases](https://github.com/Meiuxs/git-manage/releases)) and pick it in Settings, or drop it onto the install area.

### 2. From a folder

For local development: start the build watcher first so code changes rebuild the bundle.

```sh
pnpm install
pnpm dev        # watches source changes and writes packages/openchamber/dist
```

Pick the `packages/openchamber` folder when installing. The host loads only built files under `dist/`; a source branch has none and is rejected as an invalid manifest.

For a one-off build (no watcher):

```sh
pnpm build
```

> If `pnpm` is not installed globally, replace `pnpm` with `corepack pnpm` in the commands above (`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`).

### 3. From a Git URL

Paste the repository URL; the host shallow-clones it and installs (the repository must contain the built files too):

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` is the branch the release workflow produces; it contains only `package.json` and `dist/`.

> Note: the extension's page and service are build artifacts and are not committed to source branches, so a source branch cannot be installed directly. Releases are produced from `main` only; `dev` is the development branch, and feature branches are not released.

## VS Code extension

The VS Code version provides sidebar branch / commit views and a full bottom panel (with Console and Worktrees tabs). Install it from the VS Code Extensions view by searching for `thlg.git-manager-vscode`, or download `git-manager-vscode-<version>.vsix` from [Releases](https://github.com/Meiuxs/git-manage/releases) and use "Install from VSIX". See the [VS Code extension README](packages/vscode/README.md) for features, commands, and usage notes.

## Roadmap

- Free professional Git visualization from any single editor — a comfortable branch and commit experience in every environment
- Distill core capabilities; now available for OpenChamber and VS Code, with more platforms to come
- Keep polishing interaction details against the bar set by mature IDEs, so every click feels natural
- Built in the open — contributions and attention are welcome

## Acknowledgements

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community) — the design and implementation of its Git tool window is the most important reference for this project (Apache 2.0 license)
- [DetachHead/rebased](https://github.com/DetachHead/rebased) — an important reference for the Git management panel features

> **Trademark notice**: IntelliJ IDEA is a registered trademark of JetBrains s.r.o. This project is not affiliated with, endorsed by, or sponsored by JetBrains; mentions are solely to describe interaction references.

## License

Licensed under the [Apache License 2.0](LICENSE), Copyright 2026 GuoChen-thlg.
