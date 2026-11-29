<p align="center">
  <img src="brand/pandora-banner.png" alt="Pandora — Corporate Document & Media Suite" width="640" />
</p>

# Pandora — Corporate Document & Media Suite (Windows 10 & 11)

[![CI](https://github.com/pedroaug-dev/pandora/actions/workflows/ci.yml/badge.svg)](https://github.com/pedroaug-dev/pandora/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/tag/pedroaug-dev/pandora?label=release&color=2563eb)](https://github.com/pedroaug-dev/pandora/tags)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011%20x64-0284c7)](https://github.com/pedroaug-dev/pandora)
[![Stack](https://img.shields.io/badge/stack-Tauri%20v2%20%2B%20Rust%20%2B%20React%2019-1d4ed8)](https://github.com/pedroaug-dev/pandora)
[![License: Proprietary](https://img.shields.io/badge/license-Proprietary%20%E2%80%94%20All%20Rights%20Reserved-0f172a.svg)](LICENSE)

**Pandora** é uma workstation desktop nativa, 100% offline e portátil para **Windows 10 e Windows 11 (x64)** construída em **Tauri v2 + Rust + React 19 + TypeScript + Tailwind CSS v4**. Projetada para rodar diretamente de um **pendrive USB** (zero rastros) ou ser instalada offline com 1 clique sem exigir privilégios de administrador.

---

## Principais Suítes Integradas

- **Suíte PDF Pro (31 Ferramentas Offline):**
  - **Compressão PDF v2:** Descompressão direta de streams `/Subtype /Image`, deduplicação BLAKE3, otimização multi-estratégia em paralelo (Rayon), empacotamento PDF 1.5 `/ObjStm` + `/XRef` e proteção estrita contra inflação de arquivo, preservando texto vetorial.
  - **Assinador Visual & Digital (PKCS#7):** Modal expansível com fundo desfocado para desenho de assinatura, demarcação clicando e arrastando na página com escopo configurável, e assinatura criptográfica `/adbe.pkcs7.detached` com **certificados locais do Windows (`Cert:\CurrentUser\My` — A1 e Token/Smartcard A3)** ou importação `.pfx`/`.p12`.
  - **Workspaces Visuais Dedicados:** Edição visual exclusiva (texto, marca-texto, moldura, corretivo, carimbo, desenho), Censura LGPD permanente, Rotação visual e Divisor minimalista (por intervalo, blocos fixos ou **Limite de MB para PJe/e-SAJ/E-mail**).
  - **Proteção & Conversões:** Criptografia PDF compatível com Adobe/Edge (incluindo senhas longas), desbloqueio inline na prévia, PDF ↔ Office (`.docx`, `.xlsx`, `.pptx` ECMA-376 sem avisos de reparo), Imagens ↔ PDF com Modo Scanner e Comparador de PDFs.
- **Prévia Visual Universal:** Visualização imediata após upload e antes do download para PDFs em página inteira (100% zoom), imagens, arquivos compactados e **documentos Office (`.docx`, `.pptx`, `.xlsx`) renderizados visualmente página a página**.
- **Compactação Semântica & Arquivos:** `.ZIP` com **PKWARE ZipCrypto nativo em Rust** (100% compatível com "Extrair Tudo" do Windows Explorer) ou **AES-256**, `.7Z` (LZMA2), `.TAR.GZ`, proteção contra Zip-Slip e **Compactação Semântica** (otimiza mídias/PDFs internamente antes de empacotar).
- **Estúdio de Imagens em Lote:** OxiPNG lossless, JPEG otimizado, WebP, `.ICO` multi-resolução Windows (16→256px), filtro **CamScanner offline**, cortes e limpeza automática de EXIF/GPS.
- **Estúdio Vídeo & Áudio:** Detecção automática de GPU (NVENC/QuickSync/AMF), **Compressão 2-Pass por tamanho alvo em MB**, corte/rotação/extração **Lossless**, normalização `-16 LUFS` e GIF adaptativo.
- **Dados, OCR & Privacidade:** Conversor `CSV ↔ XLSX ↔ JSON ↔ YAML ↔ XML ↔ Markdown ↔ HTML` com corretor automático UTF-8/Windows-1252, **OCR nativo Windows 10/11 Zero-Byte (WinRT)**, Higienizador Universal de Metadados, Caçador de Duplicados (BLAKE3), Renomeador em Lote e QR Code offline.
- **Receitas 1-Clique & Central Pendrive ↔ PC:** Pipelines multi-etapa, detecção automática de unidade USB removível, instalador/atualizador offline sem admin e integração com o menu de contexto do Windows Explorer.

---

## Arquitetura & Versionamento (GitFlow Senior DevOps)

O repositório segue estritamente **GitFlow**, **Conventional Commits** e **Semantic Versioning**:

```text
main          ──●──────────●──────────●──────────●  (v0.1.0 → v0.5.0 → v0.9.0 → v1.0.0)
               /          /          /          /
release/*     ●──────────●──────────●──────────●
             /          /          /          /
develop   ──●────●─────●────●─────●────●─────●──●
                 \    /     \    /     \    /
feat/*            ●──●       ●──●       ●──●   (platform-core, engines, ui, visual-workspaces)
```

Consulte [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [CONTRIBUTING.md](CONTRIBUTING.md) e [CHANGELOG.md](CHANGELOG.md) para detalhes arquiteturais e histórico de releases.

---

## Como Compilar & Executar

```powershell
# Instalar dependências do frontend
npm ci

# Desenvolvimento (Vite + Tauri)
npm run tauri dev

# Verificação de build frontend + testes automatizados Rust
npm run build
cd src-tauri && cargo test --lib

# Build release incremental rápido direto para o app instalado (%LOCALAPPDATA%\Pandora)
.\scripts\build-installed-fast.ps1

# Build final LTO otimizado para pendrive em dist-portable\Pandora\
.\scripts\build-portable-usb.ps1
```

## Licença & Marca Registrada

**Copyright © 2026 Pedro Augusto Guimarães Santos. Todos os direitos reservados.**

Este software é proprietário e comercial, protegido pelos termos de [LICENSE](LICENSE). A marca nominativa **Pandora**, seu logotipo oficial em camadas e toda a identidade visual contida em [`brand/`](brand/) são de propriedade exclusiva do titular — consulte [TRADEMARK.md](TRADEMARK.md).
