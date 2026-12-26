**Langue**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · **Français** · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

Un outil de gestion Git graphique multiplateforme, fourni sous forme d'extension pour [OpenChamber](https://docs.openchamber.dev/sdk/) et [VS Code](packages/vscode/README.md). Son design d'interaction s'inspire étroitement de la fenêtre Git d'IntelliJ IDEA, permettant aux développeurs habitués aux workflows Git de type IDE de démarrer immédiatement — gestion des branches, navigation des commits et comparaison de diffs, comme chez eux. Site web : [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## Fonctionnalités

- **Gestion des branches**: Parcourir les branches locales et distantes groupées, étoiler vos branches préférées, créer, renommer, basculer, supprimer et comparer des branches. La position de la branche est enregistrée avant suppression, une suppression accidentelle peut donc être annulée directement depuis la notification. Les branches non fusionnées sont clairement signalées, la branche active est verrouillée contre les erreurs
- **Modifications locales**: Sections distinctes pour les fichiers non indexés et indexés, avec indexation, désindexation et abandon fichier par fichier ; le formulaire de commit prend en charge Amend, Commit et Commit & Push, et peut définir l’upstream après confirmation s’il n’existe pas
- **Historique des commits**: Liste des commits avec graphe et détails ; opérations courantes comme cherry-pick, revert, reset et stash
- **Comparaison de diffs**: Diffs au niveau fichier et commit avec vues côte à côte / unifiée, retour à la ligne, grande fenêtre et historique de fichier
- **Filtrage intelligent**: Casse, expressions rationnelles, branche, auteur, date et chemin combinables ; les chemins prennent en charge la sélection multiple de type IDEA
- **Multi-projets et Worktrees**: Changer de projet Git enregistré dans l’hôte depuis le panneau gauche ; le groupe Worktrees se trouve en haut de l’arbre des branches avec création, suppression et nettoyage des entrées obsolètes
- **Interface multilingue**: 12 langues intégrées, dont le chinois, l'anglais, le japonais, le coréen, l'allemand et le français ; les textes et les formats de date suivent automatiquement la langue du système, voir [notes i18n](packages/openchamber/I18N.md)

![Capture de la page](docs/images/panel.png)

## Installation

Installer depuis **Paramètres → Extensions** d'OpenChamber ; trois méthodes sont prises en charge. Une fois installé, ouvrez Git Manager dans la section **Pages** de la barre latérale gauche (c'est une page plein écran et elle n'occupe pas le panneau de contexte à droite). Avant la première utilisation, approuvez le service local de l'extension sur la même page : l'extension exécute git à travers lui, et la page affiche « service local non activé » tant que ce n'est pas fait.

### 1. Depuis un ZIP

Téléchargez le `git-manager-<version>.zip` correspondant (voir [Releases](https://github.com/Meiuxs/git-manage/releases)) et sélectionnez-le dans les paramètres, ou déposez-le sur la zone d'installation.

### 2. Depuis un dossier

Pour le développement local : démarrez d'abord le watcher de build afin que les modifications reconstruisent le bundle.

```sh
pnpm install
pnpm dev        # surveille les sources et écrit dans packages/openchamber/dist
```

Choisissez le dossier `packages/openchamber` lors de l'installation. L'hôte ne charge que les fichiers construits sous `dist/` ; une branche source n'en contient pas et est refusée comme manifeste invalide.

Pour une construction unique (sans watcher) :

```sh
pnpm build
```

> Si `pnpm` n'est pas installé globalement, remplacez `pnpm` par `corepack pnpm` dans les commandes ci-dessus (`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`).

### 3. Depuis une URL Git

Collez l'URL du dépôt ; l'hôte le clone en profondeur 1 puis l'installe (le dépôt doit aussi contenir les fichiers construits) :

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` est la branche produite par le workflow de release ; elle ne contient que `package.json` et `dist/`.

> Remarque : la page et le service de l'extension sont des artefacts de build et ne sont pas versionnés dans les branches source ; une branche source ne peut donc pas être installée directement. Les releases ne sont produites que depuis `main` ; `dev` est la branche de développement et les branches de fonctionnalité ne sont pas publiées.

## Extension VS Code

La version VS Code fournit des vues latérales branches / commits et un panneau inférieur complet (onglets Console et Worktrees). Installez-la depuis la vue Extensions de VS Code en recherchant `thlg.git-manager-vscode`, ou téléchargez `git-manager-vscode-<version>.vsix` depuis [Releases](https://github.com/Meiuxs/git-manage/releases) puis utilisez « Installer depuis un VSIX ». Voir le [README de l'extension VS Code](packages/vscode/README.md) pour les fonctionnalités, commandes et notes d'utilisation.

## Feuille de route

- Libérer la visualisation Git professionnelle de tout éditeur unique — une expérience branche et commit agréable dans chaque environnement
- Faire évoluer les capacités clés ; déjà disponibles pour OpenChamber et VS Code, d'autres plateformes à venir
- Continuer à peaufiner les détails d'interaction à l'image des IDE matures, pour que chaque clic soit intuitif
- Projet open source, participation bienvenue

## Remerciements

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community) — la conception et l'implémentation de sa fenêtre Git sont la référence principale de ce projet (licence Apache 2.0)
- [DetachHead/rebased](https://github.com/DetachHead/rebased) — référence importante pour les fonctionnalités du panneau de gestion Git

> **Mention de marque** : IntelliJ IDEA est une marque déposée de JetBrains s.r.o. Ce projet n'est ni affilié, ni sponsorisé, ni approuvé par JetBrains ; les mentions visent uniquement à décrire des références d'interaction.

## Licence

Ce projet est publié sous [Apache License 2.0](LICENSE), Copyright 2026 GuoChen-thlg.
