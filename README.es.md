**Idioma**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · **Español** · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

Una herramienta gráfica de gestión de Git multiplataforma, disponible como extensión para [OpenChamber](https://docs.openchamber.dev/sdk/) y [VS Code](packages/vscode/README.md). Su diseño de interacción sigue de cerca la ventana de Git de IntelliJ IDEA, de modo que quienes están acostumbrados a un flujo de trabajo de Git estilo IDE pueden empezar de inmediato: gestión de ramas, revisión de commits y comparación de diferencias, en cualquier entorno. Sitio web: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## Funcionalidades

- **Gestión de ramas**: Explorar ramas locales y remotas agrupadas, marcar favoritas y crear, renombrar, cambiar, eliminar y comparar ramas. La posición de la rama se guarda antes de eliminarla, así que un borrado accidental puede deshacerse directamente desde la notificación. Las ramas sin fusionar se señalan con claridad y la rama actual se bloquea para evitar errores
- **Cambios locales**: Secciones separadas para archivos sin preparar y preparados, con acciones para preparar, despreparar y descartar archivos individuales; el formulario de commit admite Amend, Commit y Commit y push, y puede configurar el upstream tras confirmarlo si no existe
- **Historial de commits**: Lista de commits con gráfico y detalles; operaciones habituales como cherry-pick, revert, reset y stash
- **Comparación de diferencias**: Diferencias a nivel de archivo y de commit con vista lado a lado / unificada, ajuste de línea, ventana ampliada e historial de archivos
- **Filtrado inteligente**: Combinar filtros por mayúsculas y minúsculas, expresión regular, rama, autor, fecha y ruta; las rutas admiten selección múltiple en árbol al estilo IDEA
- **Varios proyectos y Worktrees**: Cambiar entre proyectos Git registrados en el host desde el panel izquierdo; el grupo Worktrees aparece arriba del árbol de ramas con crear, eliminar y limpiar entradas obsoletas
- **Interfaz multilingüe**: 12 idiomas integrados, incluidos chino, inglés, japonés, coreano, alemán y francés; los textos y los formatos de fecha siguen automáticamente el idioma del sistema, ver [notas de i18n](packages/openchamber/I18N.md)

![Captura de la página](docs/images/panel.png)

## Instalación

Instálalo desde **Ajustes → Extensiones** de OpenChamber; se admiten tres formas. Una vez instalado, abre Git Manager en la sección **Páginas** de la barra lateral izquierda (es una página a pantalla completa y no ocupa el panel de contexto derecho). Antes del primer uso, aprueba el servicio local de la extensión en esa misma página: la extensión ejecuta git a través de él y, hasta entonces, la página muestra «servicio local no habilitado».

### 1. Desde un ZIP

Descarga el `git-manager-<version>.zip` correspondiente (ver [Releases](https://github.com/Meiuxs/git-manage/releases)) y selecciónalo en los ajustes, o arrástralo a la zona de instalación.

### 2. Desde una carpeta

Para desarrollo local: inicia primero el watcher de compilación para que los cambios reconstruyan el paquete.

```sh
pnpm install
pnpm dev        # vigila los cambios y escribe en packages/openchamber/dist
```

Elige la carpeta `packages/openchamber` al instalar. El host solo carga los archivos compilados en `dist/`; una rama de código fuente no los contiene y se rechaza como manifiesto no válido.

Para una compilación única (sin watcher):

```sh
pnpm build
```

> Si `pnpm` no está instalado globalmente, sustituye `pnpm` por `corepack pnpm` en los comandos anteriores (`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`).

### 3. Desde una URL de Git

Pega la URL del repositorio; el host lo clona en superficial y lo instala (el repositorio también debe contener los archivos compilados):

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` es la rama que genera el flujo de publicación; solo contiene `package.json` y `dist/`.

> Nota: la página y el servicio de la extensión son artefactos de compilación y no se versionan en las ramas de código fuente, así que una rama de código fuente no se puede instalar directamente. Las versiones solo se generan desde `main`; `dev` es la rama de desarrollo y las ramas de funcionalidad no se publican.

## Extensión para VS Code

La versión de VS Code ofrece vistas laterales de ramas y commits y un panel inferior completo (con pestañas Consola y Worktrees). Instálala desde la vista de extensiones de VS Code buscando `thlg.git-manager-vscode`, o descarga `git-manager-vscode-<version>.vsix` desde [Releases](https://github.com/Meiuxs/git-manage/releases) e instálala con «Instalar desde VSIX». Consulta funciones, comandos y notas en el [README de la extensión de VS Code](packages/vscode/README.md).

## Hoja de ruta

- Liberar la visualización profesional de Git de cualquier editor concreto, para tener una experiencia cómoda de ramas y commits en todos los entornos
- Consolidar las capacidades clave; ya disponibles para OpenChamber y VS Code, con más plataformas por venir
- Seguir puliendo los detalles de interacción tomando como referencia IDEs maduros, para que cada clic resulte natural
- Código abierto: comentarios y contribuciones son bienvenidos

## Agradecimientos

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community): el diseño y la implementación de su ventana de Git son la principal referencia de este proyecto (licencia Apache 2.0)
- [DetachHead/rebased](https://github.com/DetachHead/rebased): referencia importante para las funciones del panel de gestión de Git

> **Aviso de marca comercial**: IntelliJ IDEA es una marca registrada de JetBrains s.r.o. Este proyecto no está afiliado, patrocinado ni respaldado por JetBrains; las menciones se realizan únicamente para describir referencias de interacción.

## Licencia

Este proyecto se distribuye bajo la [Apache License 2.0](LICENSE), Copyright 2026 GuoChen-thlg.
