**Sprache**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · **Deutsch** · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.5-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

Eine plattformübergreifende, grafische Git-Verwaltung, verfügbar als [OpenChamber](https://docs.openchamber.dev/sdk/)–Erweiterung. Das Interaktionsdesign orientiert sich eng am Git-Fenster von IntelliJ IDEA, sodass Entwickler, die einen IDE-artigen Git-Workflow gewohnt sind, sofort loslegen können — vertrautes Branch-Management, Commit-Durchsicht und Diff-Vergleiche, überall. Website: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## Funktionen

- **Branch-Management**: Lokale und Remote-Branches in Gruppen durchsuchen, Lieblingsbranches markieren; Erstellen, Umbenennen, Wechseln und Löschen mit einem Klick. Die Branch-Position wird vor dem Löschen gespeichert, sodass ein versehentliches Löschen direkt aus der Benachrichtigung rückgängig gemacht werden kann. Nicht gemergte Branches werden klar markiert, der aktuelle Branch ist gegen Fehlbedienungen gesperrt
- **Commit-Verlauf**: Commit-Liste mit Graph und Commit-Details; gängige Commit-Operationen wie Cherry-Pick, Revert und Stash
- **Diff-Vergleich**: Diff-Ansicht auf Datei- und Commit-Ebene mit intuitiver Staging-Verwaltung
- **Intelligentes Filtern**: Groß-/Kleinschreibung, Regex, Branch, Autor, Datum und Pfad als kombinierbare Filter; Pfade unterstützen Mehrfachauswahl im IDEA-Stil
- **Mehrsprachige Oberfläche**: 12 eingebaute Sprachen, darunter Chinesisch, Englisch, Japanisch, Koreanisch, Deutsch und Französisch; Oberflächentexte und Datumsformate folgen automatisch der Systemsprache, siehe [i18n-Hinweise](packages/openchamber/I18N.md)

![Seiten-Screenshot](docs/images/panel.png)

## Installation

In OpenChamber unter **Einstellungen → Erweiterungen** installieren; drei Wege werden unterstützt. Nach der Installation Git Manager im Bereich **Seiten** der linken Seitenleiste öffnen (es ist eine ganzseitige Seite und belegt nicht das Kontextfenster rechts). Vor der ersten Nutzung den lokalen Dienst der Erweiterung auf derselben Seite genehmigen — die Erweiterung führt darüber git-Befehle aus; ohne Freigabe zeigt die Seite „Lokaler Dienst nicht aktiviert“.

### 1. Aus einer ZIP-Datei

Die passende `git-manager-<version>.zip` herunterladen (siehe [Releases](https://github.com/Meiuxs/git-manage/releases)) und in den Einstellungen auswählen oder in den Installationsbereich ziehen.

### 2. Aus einem Ordner

Für die lokale Entwicklung: zuerst den Build-Watcher starten, damit Änderungen das Bundle neu bauen.

```sh
pnpm install
pnpm dev        # beobachtet Quelländerungen und schreibt nach packages/openchamber/dist
```

Beim Installieren den Ordner `packages/openchamber` auswählen. Der Host lädt nur gebaute Dateien unter `dist/`; ein Quellbranch enthält keine und wird als ungültiges Manifest abgelehnt.

Für einen einmaligen Build (ohne Watcher):

```sh
pnpm build
```

### 3. Aus einer Git-URL

Die Repository-URL einfügen; der Host klont sie flach und installiert (das Repository muss ebenfalls die gebauten Dateien enthalten):

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` ist der Branch, den der Release-Workflow erzeugt; er enthält nur `package.json` und `dist/`.

> Hinweis: Seite und Dienst der Erweiterung sind Build-Artefakte und werden nicht in Quellbranches eingecheckt; ein Quellbranch lässt sich daher nicht direkt installieren. Releases entstehen nur aus `main`; `dev` ist der Entwicklungsbranch, Feature-Branches werden nicht veröffentlicht.

## Roadmap

- Professionelle Git-Visualisierung an keinen einzelnen Editor binden — in jeder Umgebung eine angenehme Branch- und Commit-Erfahrung
- Kernfähigkeiten eigenständig ausarbeiten und schrittweise zu OpenChamber, VSCode und weiteren Plattformen bringen
- Interaktionsdetails weiterhin nach dem Vorbild ausgereifter IDEs verfeinern, damit jeder Klick intuitiv wirkt
- Open Source, offene Beteiligung — Willkommen mit Interesse und Beiträgen

## Danksagung

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community) — Design und Implementierung des Git-Fensters sind die wichtigste Referenz dieses Projekts (Apache-2.0-Lizenz)
- [DetachHead/rebased](https://github.com/DetachHead/rebased) — wichtige Referenz für die Funktionen des Git-Verwaltungspanels

> **Markenhinweis**: IntelliJ IDEA ist eine eingetragene Marke der JetBrains s.r.o. Dieses Projekt steht in keiner Verbindung zu JetBrains und wird weder von JetBrains unterstützt noch gesponsert; die Nennung erfolgt ausschließlich zur Beschreibung von Interaktionsreferenzen.

## Lizenz

Dieses Projekt steht unter der [Apache License 2.0](LICENSE), Copyright 2026 GuoChen-thlg.
