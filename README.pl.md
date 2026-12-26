**Język**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · **Polski** · [한국어](README.ko.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.11-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

Wieloplatformowe graficzne narzędzie do zarządzania Git, udostępniane jako rozszerzenie dla [OpenChamber](https://docs.openchamber.dev/sdk/) i [VS Code](packages/vscode/README.md). Jego interfejs nawiązuje ściśle do okna Git w IntelliJ IDEA, dzięki czemu osoby przyzwyczajone do pracy z Git w stylu IDE mogą od razu zacząć: znajome zarządzanie gałęziami, przeglądanie commitów i porównywanie zmian, w każdym środowisku. Strona: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## Funkcje

- **Zarządzanie gałęziami**: Przeglądanie lokalnych i zdalnych gałęzi w grupach, oznaczanie ulubionych oraz tworzenie, zmiana nazwy, przełączanie, usuwanie i porównywanie gałęzi. Pozycja gałęzi jest zapisywana przed usunięciem, więc przypadkowe usunięcie można cofnąć bezpośrednio z powiadomienia. Niezmergowane gałęzie są wyraźnie oznaczone, a bieżąca gałąź jest zablokowana przed pomyłkami
- **Lokalne zmiany**: Osobne sekcje dla plików nieprzygotowanych i przygotowanych, z dodawaniem do indeksu, usuwaniem z indeksu i odrzucaniem pojedynczych plików; formularz commita obsługuje Amend, Commit oraz Commit i push, a przy braku upstream może go ustawić po potwierdzeniu
- **Historia commitów**: Lista commitów z grafem i szczegółami; typowe operacje, takie jak cherry-pick, revert, reset i stash
- **Porównywanie zmian**: Różnice na poziomie plików i commitów z widokiem obok siebie / ujednoliconym, zawijaniem wierszy, dużym oknem i historią pliku
- **Inteligentne filtrowanie**: Łączenie filtrów według wielkości liter, wyrażenia regularnego, gałęzi, autora, daty i ścieżki; ścieżki obsługują wielokrotny wybór w drzewie w stylu IDEA
- **Wiele projektów i Worktrees**: Przełączanie między projektami Git zarejestrowanymi w hoście za pomocą lewego panelu; grupa Worktrees znajduje się na górze drzewa gałęzi i wspiera tworzenie, usuwanie oraz czyszczenie nieaktualnych wpisów
- **Wielojęzyczny interfejs**: 12 wbudowanych języków, m.in. chiński, angielski, japoński, koreański, niemiecki i francuski; teksty i formaty dat automatycznie dostosowują się do języka systemu, zobacz [uwagi o i18n](packages/openchamber/I18N.md)

![Zrzut strony](docs/images/panel.png)

## Instalacja

Zainstaluj w OpenChamber przez **Ustawienia → Rozszerzenia**; obsługiwane są trzy sposoby. Po instalacji otwórz Git Manager w sekcji **Strony** lewego paska bocznego (to strona pełnoekranowa, nie zajmuje prawego panelu kontekstu). Przed pierwszym użyciem zatwierdź lokalną usługę rozszerzenia na tej samej stronie — rozszerzenie wykonuje przez nią polecenia git; do czasu zatwierdzenia strona pokazuje „lokalna usługa nie jest włączona”.

### 1. Z pliku ZIP

Pobierz odpowiedni `git-manager-<version>.zip` (zobacz [Releases](https://github.com/Meiuxs/git-manage/releases)) i wybierz go w ustawieniach albo przeciągnij na obszar instalacji.

### 2. Z folderu

Dla lokalnego rozwoju: najpierw uruchom obserwator budowania, aby zmiany przebudowywały pakiet.

```sh
pnpm install
pnpm dev        # obserwuje zmiany i zapisuje do packages/openchamber/dist
```

Podczas instalacji wybierz folder `packages/openchamber`. Host ładuje tylko zbudowane pliki z `dist/`; gałąź źródeł ich nie zawiera i jest odrzucana jako nieprawidłowy manifest.

Dla jednorazowego budowania (bez obserwatora):

```sh
pnpm build
```

> Jeśli `pnpm` nie jest zainstalowany globalnie, zastąp `pnpm` przez `corepack pnpm` w powyższych poleceniach (`corepack pnpm install` / `corepack pnpm dev` / `corepack pnpm build`).

### 3. Z adresu URL Git

Wklej adres repozytorium; host sklonuje je płytko i zainstaluje (repozytorium także musi zawierać zbudowane pliki):

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release` to gałąź tworzona przez proces wydania; zawiera tylko `package.json` i `dist/`.

> Uwaga: strona i usługa rozszerzenia są artefaktami budowania i nie są wersjonowane w gałęziach źródeł, więc gałęzi źródeł nie można zainstalować bezpośrednio. Wydania powstają tylko z `main`; `dev` to gałąź rozwojowa, a gałęzie funkcji nie są publikowane.

## Rozszerzenie VS Code

Wersja VS Code udostępnia widoki gałęzi i commitów na pasku bocznym oraz pełny dolny panel (z zakładkami Konsola i Worktrees). Zainstaluj je w widoku rozszerzeń VS Code, wyszukując `thlg.git-manager-vscode`, lub pobierz `git-manager-vscode-<version>.vsix` z [Releases](https://github.com/Meiuxs/git-manage/releases) i użyj „Zainstaluj z VSIX”. Szczegóły funkcji, poleceń i użycia znajdziesz w [README rozszerzenia VS Code](packages/vscode/README.md).

## Plany

- Uwolnić profesjonalną wizualizację Git od konkretnego edytora — wygodna praca z gałęziami i commitami w każdym środowisku
- Rozwijać kluczowe możliwości niezależnie — już dostępne dla OpenChamber i VS Code, kolejne platformy w planach
- Stale dopracowywać szczegóły interakcji, wzorując się na dojrzałych IDE, by każde kliknięcie było intuicyjne
- Otwarty kod źródłowy — zapraszamy do udziału

## Podziękowania

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community) — projekt i implementacja okna Git są najważniejszym wzorcem tego projektu (licencja Apache 2.0)
- [DetachHead/rebased](https://github.com/DetachHead/rebased) — istotny wzorzec dla funkcji panelu zarządzania Git

> **Zastrzeżenie znaku towarowego**: IntelliJ IDEA jest zarejestrowanym znakiem towarowym JetBrains s.r.o. Projekt ten nie jest powiązany z JetBrains ani nie jest przez JetBrains wspierany czy sponsorowany; wzmianki mają wyłącznie na celu opisanie obiektów odniesienia interakcji.

## Licencja

Projekt jest udostępniany na licencji [Apache License 2.0](LICENSE), Copyright 2026 GuoChen-thlg.
