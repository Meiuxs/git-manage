**Dil**: [简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Українська](README.uk.md) · [Polski](README.pl.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · **Türkçe**

# Git Manage

[![CI](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml/badge.svg)](https://github.com/Meiuxs/git-manage/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.0.5-blue)
![license](https://img.shields.io/badge/license-Apache%202.0-blue)

[OpenChamber](https://docs.openchamber.dev/sdk/) eklentisi olarak sunulan, platformlar arası bir grafik Git yönetim aracı. Arayüz etkileşimi IntelliJ IDEA'nın Git araç penceresini yakından izler; IDE tarzı Git iş akışına alışkın geliştiriciler tanıdık dal yönetimi, commit inceleme ve diff karşılaştırmayı her ortamda hemen kullanabilir. Web sitesi: [meiuxs.github.io/git-manage](https://meiuxs.github.io/git-manage/)

## Özellikler

- **Dal yönetimi**: Yerel ve uzak dalları gruplar halinde gezinin, sık kullanılanları işaretleyin; tek tıkla oluşturun, yeniden adlandırın, geçiş yapın ve silin. Silmeden önce dal konumu kaydedilir, böylece yanlışlıkla silinen dal bildirimden doğrudan geri alınabilir. Birleştirilmemiş dallar açıkça belirtilir, geçerli dal hatalı işlemlere karşı kilitlenir
- **Commit geçmişi**: Grafikli commit listesi ve commit ayrıntıları; cherry-pick, revert ve stash gibi yaygın işlemler
- **Diff karşılaştırma**: Dosya ve commit düzeyinde diff görünümü, sezgisel hazırlama alanı yönetimi
- **Akıllı filtreleme**: Büyük/küçük harf, düzenli ifade, dal, yazar, tarih ve yolu birleştirerek filtreleyin; yollar IDEA tarzı ağaçta çoklu seçimi destekler
- **Çok dilli arayüz**: Çince, İngilizce, Japonca, Korece, Almanca, Fransızca dahil 12 dil yerleşik. Arayüz metinleri ve tarih biçimleri sistem diline otomatik uyar; ayrıntılar için [i18n notları](packages/openchamber/I18N.md)

![Sayfa ekran görüntüsü](docs/images/panel.png)

## Kurulum

OpenChamber'da **Ayarlar → Uzantılar** bölümünden kurun; üç yöntem desteklenir. Kurulumdan sonra Git Manager'ı sol kenar çubuğundaki **Sayfalar** bölümünden açın (tam ekran bir sayfadır ve sağdaki bağlam panelini kullanmaz). İlk kullanımdan önce aynı sayfada uzantının yerel servisini onaylayın — uzantı git komutlarını bunun üzerinden çalıştırır; onaylanana kadar sayfa “yerel servis etkin değil” gösterir.

### 1. ZIP'ten kurulum

İlgili `git-manager-<version>.zip` dosyasını indirin ([Releases](https://github.com/Meiuxs/git-manage/releases) sayfasına bakın) ve ayarlarda seçin ya da kurulum alanına sürükleyin.

### 2. Klasörden kurulum

Yerel geliştirme içindir: önce geliştirme modunda derleme izleyicisini başlatın, kod değişiklikleri paketi otomatik olarak yeniden derler.

```sh
pnpm install
pnpm dev        # kaynak değişikliklerini izler ve packages/openchamber/dist altına yazar
```

Kurulum sırasında `packages/openchamber` klasörünü seçin. Ana makine yalnızca `dist/` altındaki derlenmiş dosyaları yükler; kaynak dalında bunlar olmadığı için geçersiz bildirim olarak reddedilir.

Yalnızca bir kez derlemek için (izleyici olmadan):

```sh
pnpm build
```

### 3. Git URL'sinden kurulum

Depo adresini girin; ana makine sığ bir klon yapıp kurar (depoda derlenmiş dosyalar da bulunmalıdır):

```
https://github.com/Meiuxs/git-manage.git#release
```

`#release`, sürüm iş akışının oluşturduğu daldır; yalnızca `package.json` ve `dist/` içerir.

> Not: uzantının sayfası ve servisi derleme çıktısıdır ve kaynak dallarına işlenmez; bu nedenle kaynak dalı doğrudan kurulamaz. Sürümler yalnızca `main` üzerinden üretilir; `dev` geliştirme dalıdır ve özellik dalları yayımlanmaz.

## Yol haritası

- Profesyonel Git görselleştirmesini tek bir düzenleyiciye bağlı olmaktan çıkarıp her ortamda rahat bir dal ve commit deneyimi sunmak
- Temel yetenekleri bağımsız olarak geliştirip OpenChamber, VSCode ve daha fazla platforma taşımak
- Olgun IDE'leri ölçü alarak etkileşim ayrıntılarını iyileştirmeye devam etmek; her tıklama sezgisel olsun
- Açık kaynak, birlikte geliştirme: ilgi ve katkılarınızı bekliyoruz

## Teşekkür

- [JetBrains intellij-community](https://github.com/JetBrains/intellij-community) — Git araç penceresinin tasarımı ve uygulaması bu projenin en önemli referansıdır (Apache 2.0 lisansı)
- [DetachHead/rebased](https://github.com/DetachHead/rebased) — Git yönetim paneli özellikleri için önemli bir referans

> **Marka bildirimi**: IntelliJ IDEA, JetBrains s.r.o. tescilli bir markasıdır. Bu proje JetBrains ile bağlantılı değildir ve JetBrains tarafından onaylanmaz veya sponsorlanmaz; atıflar yalnızca etkileşim referanslarını açıklamak içindir.

## Lisans

Bu proje [Apache License 2.0](LICENSE) ile açık kaynak olarak sunulmuştur, Copyright 2026 GuoChen-thlg.
