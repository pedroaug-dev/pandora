# Pandora — Arquitetura Senior (Windows 10 & 11 Portable All-in-One)

> **Codinome:** Pandora (Ícone: *Raposa do Sol / Sun Fox*)  
> **Alvo:** Windows 10 (1903+) & Windows 11 (x64)  
> **Modos de Execução:** 100% Portátil via Pendrive (Zero-Footprint) + Instalador Offline 1-Clique no PC (Sem Admin) + Atualizador Pendrive → PC

---

## 1. Visão & Princípios Arquiteturais

O **Pandora** foi projetado para substituir uma pilha inteira de softwares pagos, pesados ou dependentes da nuvem (**iLovePDF**, **Adobe Acrobat Pro**, **Format Factory**, **7-Zip/WinRAR**, **CamScanner** e conversores de dados) em um único aplicativo nativo Windows:

1. **Zero Bloat / Performance Nativa:** Shell em **Tauri v2 (Rust + WebView2 nativo do Windows 10/11)**. Em vez de empacotar um navegador Chromium inteiro (Electron ~150 MB / ~400 MB RAM), o binário principal pesa ~12–18 MB e consome ~40–70 MB de RAM.
2. **Offline-First & Privacidade Total:** Nenhum arquivo sai do computador. Todo processamento (PDF, OCR nativo do Windows, compressão de imagens, compactação semântica, vídeo/áudio, conversão de dados e limpeza de metadados) ocorre localmente.
3. **Arquitetura Modular (Núcleo + Motores + Plug-ins):**
   - **Core Nativo em Rust:** PDF, Imagens (MozJPEG/OxiPNG/WebP/AVIF), Compactação (ZIP/7z/Zstd/Tar + Compactação Semântica), Dados (CSV/XLSX/JSON/YAML/XML/MD + corretor UTF-8/ANSI), Duplicados (BLAKE3), Metadados, QR Code, OCR WinRT nativo, Instalador & Explorer Context Menu.
   - **Motores Portáteis (`engines/`):** Detecção automática de `ffmpeg.exe`, `ffprobe.exe`, `qpdf.exe` e `gs/` (Ghostscript) ao lado do executável — se presentes no pendrive, ativam aceleração GPU, transcodificação de vídeo/áudio, lossless cut, compressão 2-pass por tamanho alvo em MB e PDF/A.
   - **Módulos Opcionais (`modules/`):** Descoberta dinâmica de pacotes extras no pendrive (`office/`, `ai-vision/`, `ai-audio/`), mantendo o pacote base ultraleve.
4. **Resiliência a Pendrive (USB-Safe):**
   - Escritas atômicas (`arquivo.tmp` → `rename`) para evitar corrupção em remoção brusca.
   - Detecção automática de mídia removível (`GetDriveTypeW` + `portable.flag`).
   - Diretório de dados totalmente relativo (`./data`) em modo portátil e limpeza automática de `./temp` ao encerrar.

---

## 2. Layout de Distribuição no Pendrive / PC

```text
Pandora/
├── Pandora.exe                  # Executável nativo x64 com ícone Raposa do Sol embutido
├── portable.flag                # Força modo 100% portátil (sem tocar no Registro ou AppData)
├── engines/                     # Motores portáteis opcionais/incluídos (auto-detectados)
│   ├── ffmpeg.exe               # Vídeo/Áudio, GPU NVENC/QSV/AMF, 2-Pass Target MB, Lossless Cut
│   ├── ffprobe.exe              # Inspeção de streams, bitrate, duração, codecs
│   ├── qpdf.exe                 # Otimização estrutural, linearização e criptografia AES-256 PDF
│   └── gs/                      # Ghostscript portátil (PDF/A e recompressão extrema)
├── modules/                     # Plug-ins opcionais plug-and-play
│   ├── office/                  # LibreOffice portátil headless (fallback sem MS Office)
│   ├── ai-vision/               # Modelos ONNX locais (remover fundo / upscale)
│   └── ai-audio/                # Whisper.cpp local (áudio/vídeo → legenda/texto)
├── data/                        # Estado portátil (viaja com o pendrive)
│   ├── config.json              # Preferências, tema, presets e Watch Folders
│   ├── recipes.json             # Pipelines/Receitas multi-etapa personalizadas
│   ├── history.json             # Histórico de tarefas + telemetria de espaço economizado
│   └── stamps/                  # Assinaturas visuais PNG e carimbos salvos
└── temp/                        # Área temporária isolada (limpa ao sair)
```

---

## 3. Arquitetura em Camadas (`src-tauri/src/`)

```text
src-tauri/src/
├── main.rs                      # Entrypoint Windows (sem console) + suporte a CLI args (Context Menu)
├── lib.rs                       # Registro de estado global, comandos Tauri e eventos
├── domain/                      # Tipos puros, PandoraError, Job Telemetry, Presets, Recipes
│   ├── error.rs
│   ├── models.rs
│   └── storage.rs               # Persistência atômica JSON (config, history, recipes)
├── platform/windows/            # Integração profunda Windows 10 & 11
│   ├── runtime.rs               # Detecção USB vs Instalado, paths portáteis, hardware & GPU
│   ├── installer.rs             # Instalador 1-Clique (%LOCALAPPDATA%), Updater USB→PC,
│   │                            # Exportador PC→Pendrive, Atalhos .lnk, HKCU Context Menu (sem admin)
│   ├── ocr.rs                   # OCR offline nativo Windows 10/11 (WinRT Windows.Media.Ocr)
│   │                            # + extração instantânea de texto da Área de Transferência
│   └── office.rs                # Detecção MS Office COM (0 MB) + fallback modules/office/
├── engines/                     # Motores de processamento isolados e testáveis
│   ├── pdf_engine.rs            # Unir, Dividir (por páginas ou por limite MB - PJe/e-mail),
│   │                            # Reordenar/Girar/Remover, Comprimir Limpo (preservando vetor),
│   │                            # Imagens↔PDF, Scanner de Foto (CamScanner), Marca d'água,
│   │                            # Numeração/Bates, Assinatura visual, Redaction/Flatten,
│   │                            # Diff de 2 PDFs, Extrator de texto/imagens, Limpeza de metadados
│   ├── image_engine.rs          # Conversão universal (PNG/JPG/WebP/AVIF/BMP/TIFF/GIF/ICO),
│   │                            # Compressão OxiPNG/MozJPEG/WebP, lote (resize/crop/watermark),
│   │                            # Limpeza EXIF/GPS, Filtro Documento Escaneado
│   ├── archive_engine.rs        # ZIP, 7z (LZMA2), TAR.GZ, TAR.ZST, inspeção de conteúdo,
│   │                            # divisão em volumes, e COMPACTAÇÃO SEMÂNTICA exclusiva
│   ├── media_engine.rs          # FFmpeg/FFprobe: conversão, Compressão por Tamanho Alvo (MB),
│   │                            # Lossless Cut/Merge/Rotate/Extract Audio, GIF/WebP, LUFS, GPU
│   ├── data_engine.rs           # CSV↔XLSX↔JSON↔YAML↔XML↔Markdown↔HTML + Corretor UTF-8/ANSI,
│   │                            # Higienizador Universal de Metadados (incl. DOCX/XLSX/PPTX),
│   │                            # Caçador de Duplicados (BLAKE3), Renomeador em Lote, QR Code
│   └── pipeline_engine.rs       # Executor de Receitas encadeadas (Multi-step Pipelines)
└── commands/                    # Handlers IPC Tauri (async, não bloqueantes, com progresso)
    ├── system_cmds.rs
    ├── pdf_cmds.rs
    ├── image_cmds.rs
    ├── archive_cmds.rs
    ├── media_cmds.rs
    ├── data_cmds.rs
    └── pipeline_cmds.rs
```

---

## 4. Funcionalidades Únicas & Diferenciais de Nível Senior

| Diferencial | Como funciona no Pandora |
| :--- | :--- |
| **Compactação Semântica** | Antes de compactar pastas em `.7z`/`.zip`, otimiza internamente PNGs, JPEGs e PDFs em staging temporário — entregando reduções de 50%–85% onde WinRAR/7-Zip mal chegam a 3%. |
| **Divisor PDF por Limite de MB** | Divide automaticamente PDFs enormes em volumes de no máximo `X MB` (ex.: `3 MB` para PJe/e-SAJ ou `10 MB` para e-mail) sem quebrar páginas nem corromper objetos. |
| **Compressão Limpa de PDF** | Reamostra apenas imagens raster embutidas (DPI + JPEG otimizado) + Flate nível 9 + remoção de objetos órfãos, preservando **100% da nitidez de fontes vetoriais**. |
| **Modo Scanner (CamScanner Offline)** | Corrige iluminação/sombra, aumenta contraste adaptativo e remove fundo cinza de fotos de documentos antes de gerar PDF enxuto. |
| **Modo Híbrido Pendrive ↔ PC** | Detecção automática de drive removível; 1 clique instala offline em `%LOCALAPPDATA%\Pandora` sem admin, cria menu de botão direito do Windows e detecta atualizações futuras quando o pendrive for espetado novamente. |
| **OCR Zero-Byte (WinRT)** | Usa a engine nativa de OCR offline do Windows 10/11 para extrair texto de imagens ou direto de um print na Área de Transferência sem adicionar 1 byte ao executável. |
| **Corretor Automático UTF-8/ANSI** | Ao converter CSV/Excel, repara acentuação quebrada (`Ã§Ã£o` → `ção`) e detecta delimitadores (`;` vs `,`) automaticamente. |
| **Menu de Contexto sem Admin** | Registra ações em `HKCU\Software\Classes\*\shell\Pandora` — funciona até em PCs corporativos sem senha de administrador. |
| **Telemetria Real de Economia** | Mede `Antes → Depois` em cada tarefa e exibe no painel inicial quanto espaço total (MB/GB) o Pandora já economizou. |

---

## 5. Identidade Visual — "Raposa do Sol" (Sun Fox)

- **Paleta:** Obsidian Dark (`#0E0C12`, `#16131D`, `#211D2B`) combinada com acentos quentes da Raposa do Sol: **Solar Gold** (`#FFB830`), **Sunset Amber** (`#FF7A18`) e **Fox Crimson** (`#E6481E`), com suporte a alternância Dark/Light limpa estilo Windows 11 Mica/Fluent.
- **Ícone:** Rosto simétrico geométrico da Raposa do Sol em alta definição, empacotado em `icon.ico` multi-resolução (`16, 24, 32, 48, 64, 128, 256 px`) no executável Windows e nos atalhos criados pelo instalador.
