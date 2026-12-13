**Idioma**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · **Português (Brasil)** · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.5-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

Uma ferramenta gráfica de gerenciamento de Git multiplataforma, disponível como extensão do [OpenChamber](https://docs.openchamber.dev/sdk/). Seu design de interação segue de perto a janela Git do IntelliJ IDEA, para que quem já está acostumado a um fluxo de trabalho Git no estilo IDE comece imediatamente: gerenciamento de branches, navegação de commits e comparação de diffs, em qualquer ambiente. Site: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## Recursos

- **Gerenciamento de branches**: Navegue por branches locais e remotas agrupadas, favorite as mais usadas; crie, renomeie, alterne e exclua com um clique. A posição do branch é registrada antes da exclusão, então uma exclusão acidental pode ser desfeita direto pela notificação. Branches não mescladas são sinalizadas com clareza e o branch atual é bloqueado para evitar enganos
- **Histórico de commits**: Lista de commits com gráfico e detalhes; operações comuns como cherry-pick, revert e stash
- **Comparação de diffs**: Visão de diffs por arquivo e por commit, com gerenciamento de staging intuitivo
- **Filtragem inteligente**: Combine filtros por maiúsculas/minúsculas, expressão regular, branch, autor, data e caminho; caminhos aceitam seleção múltipla em árvore no estilo IDEA
- **Interface multilíngue**: 12 idiomas embutidos, incluindo chinês, inglês, japonês, coreano, alemão e francês; textos e formatos de data seguem automaticamente o idioma do sistema, veja as [notas de i18n](packages/openchamber/I18N.md)

![Captura da página](docs/images/panel.png)

## Instalação

Instale em **Configurações → Extensões** do OpenChamber; há três formas. Depois de instalar, abra o Git Manager na seção **Páginas** da barra lateral esquerda (é uma página em tela cheia e não ocupa o painel de contexto à direita). Antes do primeiro uso, aprove o serviço local da extensão nessa mesma página — a extensão executa git por meio dele; até a aprovação, a página mostra “serviço local não habilitado”.

### 1. Por ZIP

Baixe o `git-manager-<version>.zip` correspondente (veja [Releases](https://github.com/Meiuxs/git-manage/releases)) e selecione-o nas configurações, ou arraste-o para a área de instalação.

### 2. Por pasta

Para desenvolvimento local: inicie primeiro o watcher de build para que as alterações reconstruam o pacote.

```sh
pnpm install
pnpm dev        # observa alterações e grava em packages/openchamber/dist
```

Escolha a pasta `packages/openchamber` ao instalar. O host carrega apenas os arquivos compilados em `dist/`; um branch de código-fonte não os contém e é recusado como manifesto inválido.

Para uma compilação única (sem watcher):

```sh
pnpm build
```

### 3. Por URL do Git

Cole a URL do repositório; o host faz um clone raso e instala (o repositório também precisa conter os arquivos compilados):

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` é o branch gerado pelo fluxo de release; contém apenas `package.json` e `dist/`.

> Observação: a página e o serviço da extensão são artefatos de build e não são versionados nos branches de código-fonte, então um branch de código-fonte não pode ser instalado diretamente. As releases saem apenas de `main`; `dev` é o branch de desenvolvimento e branches de funcionalidade não são publicados.

## Roadmap

- Libertar a visualização profissional de Git de qualquer editor específico, oferecendo uma experiência confortável de branches e commits em todos os ambientes
- Consolidar as capacidades centrais e levá-las ao OpenChamber, VSCode e a mais plataformas
- Continuar refinando detalhes de interação tendo IDEs maduras como referência, para que cada clique pareça natural
- Código aberto: comentários e contribuições são bem-vindos

## Agradecimentos

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community): o design e a implementação da janela Git são a principal referência deste projeto (licença Apache 2.0)
- [DetachHead/rebased](https://github.com/DetachHead/rebased): referência importante para os recursos do painel de gerenciamento de Git

> **Aviso de marca registrada**: IntelliJ IDEA é uma marca registrada da JetBrains s.r.o. Este projeto não é afiliado, endossado ou patrocinado pela JetBrains; as menções servem exclusivamente para descrever referências de interação.

## Licença

Este projeto é distribuído sob a [Apache License 2.0](LICENSE), Copyright 2026 GuoChen-thlg.
