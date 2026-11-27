# Changelog

Todas as mudanças relevantes do **Pandora** são documentadas neste arquivo seguindo o formato [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e [Semantic Versioning](https://semver.org/lang/pt-BR/).

## [1.0.0] - 2026-11-27

### Added
- **Assinador Visual de PDF dedicado (`VisualSignPdfWorkspace`):**
  - Modal centralizado com fundo desfocado para desenho de assinatura manuscrita em alta resolução.
  - Demarcação clicando e arrastando diretamente sobre a página do PDF com escopo flexível (página atual, todas, intervalo ou lista personalizada).
  - Suporte completo a **assinatura digital PKCS#7 (`/adbe.pkcs7.detached`)** tanto por importação de certificado `.pfx`/`.p12` quanto por detecção automática de certificados ativos no repositório local do Windows (`Cert:\CurrentUser\My`, compatível com A1 e Token/Smartcard A3).
- **Workspaces Visuais Separados (`VisualEditPdfWorkspace`, `VisualRedactPdfWorkspace`, `VisualRotatePdfWorkspace`, `VisualSplitPdfWorkspace`):**
  - Ferramentas exclusivas de edição (texto multiline estilizado, marca-texto, moldura, corretivo branco, imagem/carimbo e desenho livre), censura LGPD irreversível, rotação visual e divisão minimalista Antes/Depois.
- **Visualização Universal & Prévias Office Reais (`UniversalFilePreview`, `AdobePdfScrollViewer`):**
  - Visualizador PDF em altura cheia calibrado para exibir uma página inteira em 100% de zoom, com desbloqueio inline para PDFs protegidos por senha.
  - Renderização visual página a página para arquivos Office (`.docx`, `.pptx`, `.xlsx`) via cache BLAKE3 local.
- **Automação de Build (`scripts/`):**
  - `build-installed-fast.ps1` (build release incremental rápido direto para o app instalado) e `build-portable-usb.ps1` (build LTO portátil para pendrive).

### Fixed
- **Motor de Compressão PDF v2:** Descompressão direta de streams `/Subtype /Image`, deduplicação BLAKE3, otimização multi-estratégia paralela com Rayon (`/Indexed`, grayscale, JPEG), gravação PDF 1.5 `/ObjStm` + `/XRef` e guarda estrita contra inflação de tamanho.
- **Exportação PDF → PowerPoint (`.pptx`):** Empacotamento ECMA-376 completo (`slideMaster`, `slideLayout`, `theme`, `presProps`, `viewProps`, `tableStyles`, `docProps`) eliminando avisos de reparo no Microsoft PowerPoint.
- **Proteger PDF com senhas longas:** Gravação em tabela `xref` clássica (PDF 1.4) + strings criptografadas em formato hexadecimal, garantindo abertura consistente no Edge, Adobe Reader e Pandora (validado com senhas de 75+ caracteres).
- **Compatibilidade ZIP com senha no Windows Explorer:** Implementação pura em Rust de **PKWARE ZipCrypto** como padrão para pacotes com senha (eliminando `Erro 0x80004005` no "Extrair Tudo"), mantendo **AES-256** como opção avançada.

---

## [0.9.0] - 2026-11-26

### Added
- Interface desktop completa em React 19 + Tailwind CSS v4 com identidade visual **Raposa do Sol (Sun Fox)**, Light Mode corporativo padrão + Dark Mode WCAG AA+.
- Suíte visual de 31 ferramentas PDF, Command Palette (`Ctrl+K`), Smart Global Dropzone e telemetria real de economia de espaço.
- Módulos completos: Dashboard, Compactação, Imagens, Vídeo/Áudio, Utilitários/OCR, Receitas 1-Clique e Central Pendrive ↔ PC.

---

## [0.5.0] - 2026-11-25

### Added
- Núcleo de domínio Rust (`domain/`), persistência atômica USB-safe e integração nativa Windows 10/11 (`platform/windows/`): detecção USB, instalador 1-clique sem admin, OCR WinRT zero-byte e ponte MS Office COM.
- Todos os motores de processamento nativos (`pdf_engine`, `archive_engine`, `image_engine`, `media_engine`, `data_engine`, `pipeline_engine`) e camada IPC Tauri v2 (`commands/`).
- Suíte inicial de testes de integração em `src-tauri/src/lib.rs`.

---

## [0.1.0] - 2026-11-24

### Added
- Bootstrap inicial do projeto Tauri v2 + React 19 + TypeScript 5.8 + Vite 6 + Tailwind CSS v4.
- Identidade visual Sun Fox, ícones multi-resolução Windows, arquitetura documentada (`docs/ARCHITECTURE.md`) e pipelines GitHub Actions CI/CD.
