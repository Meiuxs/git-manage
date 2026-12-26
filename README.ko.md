**언어**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · **한국어** · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

[OpenChamber](https://docs.openchamber.dev/sdk/)와 [VS Code](packages/vscode/README.md) 확장으로 제공되는 크로스 플랫폼 Git 그래픽 관리 도구입니다. 인터페이스는 IntelliJ IDEA의 Git 도구 창을 충실히 따르므로, IDE 스타일 Git 워크플로에 익숙한 개발자가 어디서든 곧바로 익숙한 브랜치 관리, 커밋 탐색, 차이 비교를 사용할 수 있습니다. 웹사이트: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## 기능

- **브랜치 관리**: 로컬·원격 브랜치를 그룹으로 탐색하고 즐겨찾기를 지정하며, 생성·이름 변경·전환·삭제·비교를 지원합니다. 삭제 전에 브랜치 위치를 기록하므로 실수로 삭제해도 알림에서 바로 되돌릴 수 있습니다. 병합되지 않은 브랜치는 명확히 표시되고, 현재 브랜치는 실수를 막기 위해 잠깁니다
- **로컬 변경 사항**: 스테이지되지 않은 파일과 스테이지된 파일을 구분해 표시하며, 파일 단위 스테이지·언스테이지·버리기를 지원합니다. 커밋 양식은 Amend, Commit, Commit & Push를 지원하고 upstream이 없으면 확인 후 자동으로 설정합니다
- **커밋 기록**: 그래프와 상세 정보가 있는 커밋 목록, cherry-pick·revert·reset·stash 같은 주요 작업 지원
- **차이 비교**: 파일 단위와 커밋 단위 차이 보기, 나란히 보기 / 통합 보기, 줄 바꿈, 큰 창 보기, 파일 기록 지원
- **스마트 필터**: 대소문자, 정규식, 브랜치, 작성자, 날짜, 경로를 조합해 필터링하며, 경로는 IDEA 스타일 트리 다중 선택을 지원합니다
- **다중 프로젝트 및 Worktrees**: 왼쪽 패널에서 호스트에 등록된 다른 Git 프로젝트로 전환합니다. Worktrees 그룹은 브랜치 트리 상단에 있으며 생성·제거·오래된 항목 정리를 지원합니다
- **다국어 인터페이스**: 중국어, 영어, 일본어, 한국어, 독일어, 프랑스어 등 12개 언어 내장. UI 문구와 날짜 형식은 시스템 언어에 맞춰 자동으로 바뀌며, 자세한 내용은 [i18n 안내](packages/openchamber/I18N.md)를 참고하세요

![페이지 스크린샷](docs/images/panel.png)

## 설치

OpenChamber의 **설정 → 확장**에서 설치하며 세 가지 방법을 지원합니다. 설치 후 왼쪽 사이드바의 **페이지** 섹션에서 Git Manager를 엽니다(전체 화면 페이지이며 오른쪽 컨텍스트 패널을 차지하지 않습니다). 처음 사용하기 전에 같은 화면에서 확장의 로컬 서비스를 승인해야 합니다. 확장은 이 서비스를 통해 git을 실행하며, 승인 전에는 페이지에 “로컬 서비스가 활성화되지 않음”이 표시됩니다.

### 1. ZIP에서 설치

해당 버전의 `git-manager-<version>.zip`을 내려받아([Releases](https://github.com/Meiuxs/git-manage/releases) 참고) 설정에서 선택하거나 설치 영역으로 끌어다 놓습니다.

### 2. 폴더에서 설치

로컬 개발용입니다. 먼저 개발 모드로 빌드 감시를 시작하면 코드 변경 시 산출물이 자동으로 다시 빌드됩니다.

```sh
pnpm install
pnpm dev        # 소스 변경을 감시하고 packages/openchamber/dist에 출력
```

설치할 때 `packages/openchamber` 폴더를 선택합니다. 호스트는 `dist/` 아래의 빌드된 파일만 로드하며, 소스 브랜치에는 이런 산출물이 없어 매니페스트가 유효하지 않다고 거부됩니다.

한 번만 빌드하려면(감시 없이):

```sh
pnpm build
```

> `pnpm`이 전역 설치되어 있지 않다면 위 명령의 `pnpm`을 `corepack pnpm`으로 바꾸세요(`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`).

### 3. Git URL에서 설치

저장소 주소를 입력하면 호스트가 얕은 복제 후 설치합니다(저장소에도 빌드 산출물이 포함되어 있어야 합니다).

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release`는 릴리스 워크플로가 만드는 브랜치이며 `package.json`과 `dist/`만 포함합니다.

> 참고: 확장의 페이지와 서비스는 빌드 산출물이라 소스 브랜치에 커밋되지 않으므로 소스 브랜치는 직접 설치할 수 없습니다. 릴리스는 `main`에서만 생성되며, `dev`는 개발 브랜치이고 기능 브랜치는 배포하지 않습니다.

## VS Code 확장

VS Code 버전은 사이드바 브랜치 / 커밋 뷰와 콘솔·Worktrees 탭이 포함된 하단 전체 패널을 제공합니다. VS Code 확장 뷰에서 `thlg.git-manager-vscode`를 검색해 설치하거나 [Releases](https://github.com/Meiuxs/git-manage/releases)에서 `git-manager-vscode-<version>.vsix`를 내려받아 「VSIX에서 설치」로 로드하세요. 자세한 기능, 명령, 사용법은 [VS Code 확장 README](packages/vscode/README.md)를 참고하세요.

## 로드맵

- 전문적인 Git 시각화를 특정 편집기에 묶지 않고, 어떤 환경에서도 편안한 브랜치·커밋 경험 제공
- 핵심 기능을 독립적으로 다듬어 OpenChamber와 VS Code를 지원하며 더 많은 플랫폼으로 확장
- 성숙한 IDE를 기준으로 인터랙션 디테일을 계속 다듬어 모든 클릭이 자연스럽게 느껴지도록 개선
- 오픈 소스로 함께 만들어 갑니다. 관심과 참여를 환영합니다

## 감사의 글

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community) — Git 도구 창의 설계와 구현은 이 프로젝트의 가장 중요한 참고 자료입니다 (Apache 2.0 라이선스)
- [DetachHead/rebased](https://github.com/DetachHead/rebased) — Git 관리 패널 기능의 중요한 참고 자료입니다

> **상표 고지**: IntelliJ IDEA는 JetBrains s.r.o.의 등록 상표입니다. 본 프로젝트는 JetBrains와 어떤 계열 관계도 없으며, JetBrains의 보증 또는 후원을 받지 않습니다. 언급은 상호작용 참조 대상을 설명하기 위한 것입니다.

## 라이선스

이 프로젝트는 [Apache License 2.0](LICENSE)으로 공개되며, Copyright 2026 GuoChen-thlg.
