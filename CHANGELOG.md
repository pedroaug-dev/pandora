# Changelog

Todas as mudanças relevantes do **Pandora** são documentadas neste arquivo seguindo o formato [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e [Semantic Versioning](https://semver.org/lang/pt-BR/).

## [2.2.0] - 2026-12-02

### Added
- **Validador Criptográfico de Assinaturas Digitais (`Validar Assinaturas` + auditoria inline no `Assinar PDF`):**
  - Nova ferramenta dedicada `VisualVerifyPdfWorkspace` e comando Rust `pdf_verify_signatures` que auditam assinaturas **visíveis e invisíveis** diretamente nos objetos `/Type /Sig`, validando matematicamente o `/ByteRange` + PKCS#7/CMS (`SignedCms.CheckSignature`), atributo `PAdES-B-B` (`SigningCertificateV2`), algoritmo de digest (`SHA-256`/`384`/`512`), cadeia X.509 confiável no Windows/ICP-Brasil, bloqueios `DocMDP`/`FieldMDP` e hash `SHA-256` completo do documento, com detecção imediata de adulteração de 1 único byte.
- **Assinatura Digital Invisível (ISO 32000-1 §12.7.4.5):**
  - Novo modo `Invisível` em `Assinar PDF` (`Auto` | `Livre` | `Invisível`) que grava a assinatura criptográfica PAdES/PKCS#7 sem inserir marca visual na página (`/Rect [0 0 0 0]`, flag `Hidden | Locked`, sem `/AP`), com suporte a co-assinaturas incrementais, bloqueio pós-assinatura e metadados de Motivo/Localização.
- **Lupa de Ampliação (`2,4×`, somente ícone) e Zoom HD até `250%` em todos os visualizadores PDF (`PdfZoomLoupe`):**
  - Novo componente reutilizável com botão de lupa minimalista (apenas ícone) e controle de zoom `75%–250%` aplicado em `AdobePdfScrollViewer` (lente `<canvas>` em 60 FPS), `VisualRotatePdfWorkspace` (modo Ampliado HD + Grade mais alta), `VisualSignPdfWorkspace`, `VisualEditPdfWorkspace`, `VisualRedactPdfWorkspace` e `VisualWatermarkPdfWorkspace`.
- **Componente de Dropdown Nativo do Design System (`PandoraSelect`):**
  - Substituídos todos os 18 `<select>` nativos do Windows em todo o aplicativo por menus flutuantes (`Portal`) com tema Claro/Escuro, navegação por teclado, grupos de opções e prévia real das famílias tipográficas.

### Changed
- **Assinador PDF no padrão compacto gov.br & modal refinado (`VisualSignPdfWorkspace`):**
  - Dimensões padrão do selo ajustadas de `216×66 pt` (`7,62×2,33 cm`) para **`170×52 pt` (`6,00×1,83 cm`, padrão gov.br)**, comportando até 3 co-assinaturas lado a lado no rodapé A4 com ~457 DPI efetivos.
  - Removida a mensagem redundante no modal de aparência e centralizada a opção `Salvar como padrão para este certificado` exclusivamente no modal com ativação/desativação bidirecional real.
- **Bloqueio pós-assinatura ISO 32000-1 endurecido e aplicado ativamente (`pdf_engine.rs`):**
  - Conformidade estrita com ISO 32000-1 Table 253 (`/Data <Catalog>`, `/DigestMethod /SHA256`, `/Prop_Build`, `/Extensions /ADBE` nível 3, separação limpa entre certificação `DocMDP P=1` na 1ª assinatura e `FieldMDP All / SigFieldLock P=1` em co-assinaturas, `/Ff 1` ReadOnly em todos os campos AcroForm e `/F 196` nas anotações) + rejeição ativa de edições e novas assinaturas em PDFs bloqueados no backend e na UI.

### Fixed
- **HTML para PDF (`office.rs` + `commands/mod.rs` + `PdfStudioView`):**
  - Corrigido o conflito silencioso quando o Microsoft Edge já estava aberto usando `--user-data-dir` temporário isolado por conversão, adicionado percent-encoding RFC-3986 em caminhos `file:///` com espaços/acentos/`#`, normalização automática de URLs sem `https://`, validação real de cabeçalho `%PDF-` e fallback automático Edge → Chrome → Brave.
- **Estúdio de Marca d'Água (`VisualWatermarkPdfWorkspace`):**
  - Corrigido o encolhimento inexplicável de marcas d'água de imagem ao arrastá-las para a borda direita da página (evitando *shrink-to-fit* + `max-width: 100%` do Preflight) e refinado o seletor cromático personalizado para contraste nítido nos modos Claro e Escuro.

---

## [2.1.0] - 2026-11-29

### Changed
- **Novo logotipo definitivo do Pandora (Monograma "P" em três camadas vetoriais):**
  - Substituídos todos os arquivos de marca, ícones do executável (`src-tauri/icons/icon.ico`, `32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `icon.png`), SVGs da aplicação (`public/pandora-logo.svg`, `public/pandora-logo-dark.svg`, `public/pandora-banner.svg`) e o Brand Kit para INPI (`brand/`) pelo novo símbolo vetorial definitivo do **Pandora** (três lâminas arredondadas em branco puro, azul-gelo e azul cobalto formando o monograma **"P"** sobre squircle azul-obsidiana `#081129`).
  - Removidos integralmente quaisquer vestígios de identidades visuais anteriores no código-fonte, chaves de registro do Windows, scripts de build, `LICENSE`, `TRADEMARK.md`, `README.md` e documentação arquitetural.

---

## [2.0.3] - 2026-11-28

### Fixed
- **Orientação e posição exata em PDFs rotacionados (`90°`, `180°` e `270°`) (`pdf_engine.rs`):**
  - Corrigida a geração de assinaturas digitais (`/FT /Sig` Widget + `/AP /N` + co-assinaturas `/Stamp`), assinaturas visuais, overlays de edição/censura e marcas d'água/numeração de página em PDFs cujas páginas possuem `/Rotate` (`90°`, `180°` ou `270°`, inclusive herdado do nó `/Pages`).
  - Agora as coordenadas visuais são transformadas pela matriz inversa da rotação da página e o stream de aparência contra-rotaciona o conteúdo automaticamente — garantindo que a assinatura apareça **sempre na posição certa e de cabeça para cima**, nunca invertida.

---

## [2.0.2] - 2026-11-28

### Changed
- **Cabeçalho minimalista sem frases promocionais (`DashboardView` & `PdfStudioView`):** substituído o banner hero promocional da tela inicial por uma barra superior plana e direta (**Início**, telemetria discreta de hardware e atalho compacto **Buscar `Ctrl K`**), além de subtítulo objetivo na grade de ferramentas de PDF.

---

## [2.0.1] - 2026-11-28

### Fixed
- **Cores distintas nos ícones das categorias de ferramentas (`src/index.css`):** restaurada a diferenciação cromática imediata por grupo nos cards de ferramentas (**Organizar** laranja/coral, **Otimizar** verde esmeralda, **Para PDF** âmbar/dourado, **De PDF** azul celeste, **Editar** violeta e **Segurança** grafite), preservando toda a identidade visual do aplicativo no tema azul **Pandora**.

---

## [2.0.0] - 2026-11-28

### Changed — Nova Identidade Corporativa **Pandora** & Proteção Proprietária
- **Novo logotipo oficial "Pandora" (100% vetorial & multi-resolução):**
  - Substituída integralmente a identidade anterior pela nova marca geométrica **Pandora** em espectro puro de azul (safira profundo → cobalto elétrico → ciano gelo → três lâminas vetoriais em camadas), com adaptação automática entre versão vibrante (**Modo Claro**) e versão Obsidiana (**Modo Escuro**) na barra lateral e no painel inicial.
  - Gerado o pacote completo de ícones nativos do aplicativo (`src-tauri/icons/icon.ico`, `32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `icon.png`) e o **Brand Kit oficial em `brand/`** pronto para registro formal no **INPI** (matrizes `.svg`, ícones `1024×1024 px` e banner horizontal `1200×360 px`).
- **Migração completa do tema da interface para Azul Corporativo:**
  - Todos os tokens CSS, botões primários, switches, abas ativas, bordas de foco, barras de progresso, controles interativos dos workspaces visuais, integrador do Windows Explorer e `README.md` migrados do laranja para a paleta corporativa azul **Pandora** (tanto no Modo Claro quanto no Modo Escuro Obsidiana `#070C18`).
- **Licença Proprietária Comercial & Política de Marca (`LICENSE` + `TRADEMARK.md`):**
  - Substituída a licença MIT pela licença **Proprietary Commercial Software License — All Rights Reserved** em nome de **Pedro Augusto Guimarães Santos**, acompanhada da política dedicada [TRADEMARK.md](TRADEMARK.md) protegendo a marca nominativa **Pandora**, o emblema **Pandora** e todos os ativos visuais, com metadados de copyright e publicador incorporados ao `package.json`, `Cargo.toml`, `tauri.conf.json` e ao binário Windows.

---

## [1.12.1] - 2026-11-28

### Added
- **Logotipo personalizado e opacidade na assinatura digital (`VisualSignPdfWorkspace`):** ao ativar a opção **`Logotipo`** no modal **Personalizar a aparência da assinatura**, o usuário agora pode importar qualquer imagem (**PNG / JPG / WebP**) para usar como logotipo de fundo (preservando a proporção) e ajustar a **Opacidade do logotipo** (`5%`–`100%`) em tempo real — tudo salvo automaticamente junto ao perfil local do certificado quando o usuário optar por salvar suas configurações.

---

## [1.12.0] - 2026-11-28

### Added
- **Co-assinatura contínua no mesmo PDF (`VisualSignPdfWorkspace` & `JobResultBanner`):**
  - Novo botão **`+ Adicionar outra assinatura neste PDF`** exibido após concluir uma assinatura (quando o documento não foi bloqueado com `DocMDP`), recarregando automaticamente o PDF já assinado no estúdio visual — com as assinaturas anteriores visíveis na folha — para aplicar novas assinaturas em sequência via **Incremental Update** sem precisar salvar no disco e reabrir o arquivo.
  - Deslocamento automático inteligente da posição padrão (`Automática`) a cada nova co-assinatura para evitar sobreposição entre signatários, além de barra de status da sessão com lista de signatários já aplicados e botões **`Baixar PDF atual`** e **`Recomeçar do original`**.
- **Perfis salvos por certificado na máquina local (`localStorage` por impressão digital SHA-256):**
  - Nova opção explícita **`Salvar estas configurações para uso posterior`** (no painel de assinatura e no modal de aparência): guarda aparência, assinatura desenhada/imagem, motivo, localização e posicionamento vinculados ao certificado selecionado, restaurando tudo automaticamente nas próximas vezes que o mesmo certificado for escolhido (com selo **`Salvo`** na lista de certificados e botão **`Restaurar padrão`**).

### Changed
- **Novo padrão corporativo inicial para assinaturas novas:** ao iniciar o aplicativo ou escolher um certificado sem perfil salvo, todas as opções de texto da assinatura vêm marcadas (**Nome**, **Data**, **Localização**, **Motivo**, **Nome distinto** e **Etiquetas**) com modo gráfico padrão em **Texto**, deixando apenas a marca d'água/logotipo de fundo (**Logotipo**) desativada por padrão.

---

## [1.11.5] - 2026-11-28

### Improved
- **Filtro inteligente de certificados do Windows (`pdf_engine::list_windows_personal_certificates`):** oculta automaticamente certificados internos do sistema e desenvolvimento (`Microsoft Your Phone`, `CrossDevice`, `Windows Hello`, `IIS Express` / `ASP.NET Core`, `localhost`, autoassinados de GUID de dispositivo e certificados restritos a servidor TLS/EFS), exibindo apenas certificados reais de assinatura digital (A1, A3, ICP-Brasil e PKIs corporativas) no padrão do Adobe Acrobat.

---

## [1.11.4] - 2026-11-28

### Fixed
- **Girar múltiplos PDFs com aplicação em lote e download separado (`VisualRotatePdfWorkspace` & `JobResultBanner`):**
  - Corrigido o salvamento em lote no **Girar PDF**, que anteriormente sobrescrevia o resultado e retornava apenas o último arquivo processado. Agora todos os PDFs da fila são rotacionados e retornados juntos no resultado.
  - Adicionada a opção **"Girar todos os PDFs (N)"** (ativa por padrão quando há múltiplos arquivos), sincronizando rotações em lote inclusive em PDFs ainda não abertos na prévia (ou desmarcando para girar cada PDF separadamente).
  - Atualizado o banner de resultados (`JobResultBanner`) para exibir cada arquivo gerado em uma linha própria com pré-visualização ao clicar, botão individual **`Baixar`** (download separado para cada PDF), selo **`Baixado`** e botão **`Abrir pasta`** após salvar.

---

## [1.11.3] - 2026-11-28

### Changed
- **Girar PDF (`VisualRotatePdfWorkspace` & `DropZoneCard`):** removida a faixa redundante de botões de troca de arquivo abaixo do card; agora a alternância entre múltiplos PDFs acontece diretamente ao clicar no item dentro da lista **"Selecionar um ou vários PDFs para girar"** (com destaque visual e selo `Visualizando`).

---

## [1.11.2] - 2026-11-28

### Changed
- **Padronização comercial / SaaS:** placeholders, textos da interface, comentários e testes unitários padronizados com exemplos corporativos neutros para distribuição comercial.

---

## [1.11.1] - 2026-11-28

### Changed
- **Seletor de cor da Marca d'água (`VisualWatermarkPdfWorkspace`):** substituído o botão `"Outra cor"` por um círculo colorido em degradê arco-íris (`conic-gradient`) no mesmo padrão dos demais botões de cor, com anel laranja de destaque quando uma cor personalizada estiver ativa.

---

## [1.11.0] - 2026-11-28

### Added
- **Marcas d'água com imagens, múltiplas caixas, páginas por caixa e Top 10 fontes (`VisualWatermarkPdfWorkspace` & `pdf_engine::stamp_pdf`):**
  - **Marca d'água em imagem (PNG / JPG / WebP):** adicione logotipos, selos ou carimbos com fundo transparente, redimensionando proporcionalmente pelo semicírculo Pandora, girando pela alça superior, ajustando opacidade e escolhendo camada (**Atrás do texto** × **À frente de tudo**).
  - **Múltiplas caixas (adicionar e remover livremente):** botões **+ Texto** e **+ Imagem** permitem combinar várias marcas d'água no mesmo PDF, com lista clicável na barra lateral e remoção rápida tanto na lista quanto diretamente no canto superior direito da caixa selecionada na prévia.
  - **Páginas independentes por caixa + sincronização opcional:** ao clicar em cada marca d'água você define suas próprias páginas (**Todas**, **Somente pág. X**, **Ímpares**, **Pares**, **Específicas**), ou pode marcar **"Usar as mesmas páginas para todas as marcas"** para manter todas sincronizadas.
  - **Top 10 fontes mais usadas com fidelidade real no PDF:** **Arial**, **Calibri**, **Segoe UI**, **Times New Roman**, **Georgia**, **Verdana**, **Tahoma**, **Trebuchet MS**, **Garamond** e **Courier New** (com **Negrito**, **Itálico** e cor RGB livre), renderizadas em Hi-DPI transparente e deduplicadas por hash `blake3` no backend Rust para manter o PDF leve mesmo em documentos longos.

---

## [1.10.0] - 2026-11-28

### Added
- **Estúdio interativo de Marca d'água em tempo real (`VisualWatermarkPdfWorkspace` & `pdf_engine::stamp_pdf`):**
  - **Atualização em tempo real (60fps) sobre a página do PDF:** qualquer alteração em texto (inclusive múltiplas linhas), posição, rotação, tamanho (`12 pt`–`180 pt`), opacidade (`5%`–`100%`), cor, fonte ou camada aparece instantaneamente na prévia em escala 1:1 com os pontos reais do PDF.
  - **Edição direta dentro da pré-visualização:** arraste a marca d'água livremente para mover (com encaixe magnético no centro da página), gire pela alça circular superior (com atalho `Shift` de 15° em 15°) e redimensione o tamanho pela alça em **semicírculo Pandora** no canto inferior direito.
  - **Camada Atrás do texto × À frente de tudo:** alterna entre **Atrás do texto** (PDF `/BM /Multiply` + `mix-blend-mode: multiply` na prévia — mantém o texto escuro do PDF nítido por cima sem sumir em fundos brancos) e **À frente de tudo** (`/BM /Normal`).
  - **Cor e estilo da fonte personalizáveis:** paleta corporativa rápida + seletor livre de cor RGB (`<input type="color">`), 3 famílias tipográficas nativas PDF Base14 (**Helvetica**, **Times Serif**, **Courier Mono**) e estilos **Negrito** / **Itálico**, além de seleção de páginas (**Todas**, **Somente pág. X**, **Ímpares**, **Pares**, **Específicas**).

---

## [1.9.0] - 2026-11-28

### Added
- **Bloqueio de documento após assinatura (`DocMDP` / `FieldMDP` / `SigFieldLock` — ISO 32000-1):**
  - Adicionado o checkbox **"Bloquear o documento após assinar"** no **Assinar PDF** (ideal para o último signatário de um contrato, termo ou documento oficial). Quando marcado, grava `/Reference` (`/DocMDP /P 1` + `/FieldMDP /Action /All`), `/Perms /DocMDP` e `/Lock /SigFieldLock` no padrão oficial do Adobe Acrobat, impedindo novas edições ou assinaturas futuras (desmarcado por padrão para manter co-assinaturas livres).

### Improved
- **Polimento visual corporativo na assinatura digital (`VisualSignPdfWorkspace`):**
  - **Margens automáticas acima do rodapé (`44 pt` inferior × `36 pt` direita):** no modo **Automática**, a assinatura agora posiciona-se naturalmente acima da linha padrão de rodapé/paginação (*"Página 1 de X"*) sem sobrepor o texto do rodapé.
  - **Largura dinâmica da coluna esquerda:** no modo gráfico **Texto**, a coluna esquerda se ajusta à largura real do nome do titular, eliminando o vão vazio central e ampliando a legibilidade dos metadados à direita (além de centralizar a marca d'água opcional exatamente no eixo entre as duas colunas).

---

## [1.8.0] - 2026-11-28

### Added
- **Assinatura digital corporativa estilo Adobe Acrobat com fundo transparente e personalização completa (`VisualSignPdfWorkspace`):**
  - **Posicionamento automático no canto inferior direito:** ao selecionar um certificado digital, a assinatura já é posicionada automaticamente no canto inferior direito da página com tamanho corporativo fixo oficial (`216 × 66 pt`, proporção `3.27:1` — sem nunca distorcer nem ficar gigante), bastando escolher em quais páginas aplicar ou arrastar livremente para ajustar.
  - **Modo Personalizado com tamanho fixo corporativo:** clicar em qualquer ponto da página ou arrastar a assinatura posiciona exatamente onde desejar mantendo sempre a proporção formal corporativa (igual ao Adobe Acrobat).
  - **Estrutura 100% transparente em 2 colunas (padrão Adobe):** sem fundo branco nem borda laranja pesada — combina perfeitamente sobre papel timbrado, ofícios, contratos e apresentações.
  - **Modal "Personalizar a aparência da assinatura":** abas gráficas **Texto | Desenhar | Imagem | Nenhum**, prévia ao vivo sobre fundo transparente, checkboxes **Nome**, **Data**, **Localização**, **Motivo**, **Nome distinto**, **Logotipo** (marca d'água sutil central) e **Etiquetas**, seletor de **Direção do texto** (`Automático` | `Esquerda` | `Direita`), edição de Motivo/Local e persistência automática das preferências do usuário (`localStorage`).
- **Garantia de visualização imediata na prévia PDF (`pdf_engine.rs` & `AdobePdfScrollViewer.tsx`):**
  - Adicionado `/Matrix [1 0 0 1 0 0]` explícito no Form XObject `/AP /N` dos widgets `/FT /Sig` e `annotationMode: ENABLE` no `pdf.js`, assegurando renderização nítida da assinatura na prévia antes do download e no Adobe Acrobat.

---

## [1.7.0] - 2026-11-28

### Added
- **Assinatura Digital PAdES-B-B / ICP-Brasil corporativa compatível com Soluti, SERPRO e todas as ACs (`pdf_engine.rs`):**
  - **Motor nativo Win32 (`crypt32.dll::CryptSignMessage`) com suporte universal CNG/KSP + CSP:** funciona nativamente com tokens A3 modernos e antigos, cartões inteligentes e certificados em nuvem (**Soluti / Bird ID / SafeNet / Watchdata / G&D**, **SERPRO / SERPROID**, **Certisign**, **Valid**, **Serasa**, **Safeweb**, **Vidaas**, **NeoID** e PKIs corporativas / Active Directory), exibindo normalmente a janela de PIN do fabricante (`dwFlags = 0`) e mantendo fallback automático via `.NET SignedCms` para ambientes com GPO/AppLocker restrito.
  - **Atributos obrigatórios ICP-Brasil / PAdES-B-B:** embute `SHA-256` (`2.16.840.1.101.3.4.2.1`), `signingTime` (`1.2.840.113549.1.9.5`), `id-aa-signingCertificateV2` (RFC 5035, `1.2.840.113549.1.9.16.2.47`) e **cadeia completa de certificados** (`X509Chain` offline + `X509Certificate2Collection` para `.pfx`), com buffer ampliado para **16 KB DER (32.768 hex)** suportando cadeias RSA-4096 completas.
  - **Co-assinatura / Múltiplas assinaturas via Incremental Update (ISO 32000-1):** ao assinar um PDF que já possui assinatura digital anterior (de outro signatário, gestor ou representante legal), o Pandora preserva bit-a-bit os bytes originais e anexa apenas o bloco incremental (compatível tanto com `xref` clássico quanto com `/Type /XRef` stream PDF 1.5+).
  - **Selo visual clicável no Adobe Acrobat (`/AP /N`):** a assinatura visual principal é embutida como Appearance Stream no próprio Widget `/FT /Sig` (clicável no Adobe para abrir as propriedades do certificado) e carimbos extras em co-assinaturas usam anotações `/Stamp` sem alterar `/Contents` da página.
  - **Descoberta ampliada no Windows & mensagens amigáveis de PIN:** lista certificados pessoais de `CurrentUser\My` e `LocalMachine\My` (filtrando CAs puras), carrega `.pfx` sem exigir chave `Exportable` e traduz códigos Win32 de cancelamento/PIN incorreto/token desconectado.
  - Adicionado teste de integração criptográfico (`test_pades_multisign_incremental_update`) validando 2 assinaturas sequenciais no mesmo PDF com `SignedCms.CheckSignature`.

---

## [1.6.0] - 2026-11-28

### Changed
- **Download 100% manual com staging temporário em todos os módulos:**
  - Todos os comandos de processamento no backend Rust (`PDF`, `Compactar`, `Imagens`, `Vídeo e Áudio`, `Planilhas e Dados`, `Privacidade` e `Automações`) agora gravam os arquivos gerados exclusivamente na pasta temporária interna do Pandora (`temp/`) até que o usuário clique manualmente em **Baixar arquivo** / **Baixar todos** / **Baixar parte**. Nenhum arquivo é mais salvo automaticamente na pasta de origem ou em `Downloads`.
  - `JobResultBanner` agora adota `stagedDownloadOnly = true` por padrão e só exibe o botão **Abrir pasta** depois que o usuário efetivamente baixa o arquivo (ou o lote completo via **Baixar todos**), apontando sempre para o destino escolhido pelo usuário.
  - `VisualSplitPdfWorkspace` oculta o botão **Abrir pasta** até o download manual de uma ou mais partes.
  - Removidos diálogos prévios de "Salvar como" / "Pasta de saída" e caminhos automáticos na pasta de origem em **Editar PDF**, **Ocultar dados (LGPD)**, **Girar PDF**, **Assinar PDF**, **Imagens → PDF**, **Extrair imagens do PDF**, **Compactar**, **Imagens**, **Automações** e **Ações rápidas da tela inicial**.

---

## [1.5.0] - 2026-11-28

### Added
- **Percentual de progresso em tempo real durante conversões e processamentos (`BatchProgressBar`):**
  - A barra de progresso agora exibe sempre um indicador percentual nítido (`0%` → `100%`) em destaque no canto direito — com percentual exato e contador (`atual/total`) em operações por página/lote, e curva suave de avanço com tempo decorrido (`s`) em conversões contínuas no backend (como **PDF → Word**, **Office → PDF**, compressões e mídia).
  - Estendida a exibição da barra com percentual também para os módulos **Compactar**, **Imagens**, **Vídeo e Áudio**, **Utilitários** e **Automações**.

---

## [1.4.4] - 2026-11-28

### Changed
- **Alça de redimensionamento em semicírculo (`VisualEditPdfWorkspace`):**
  - Substituído o quadrado laranja no canto inferior direito das caixas selecionadas no **Editar PDF** por um **semicírculo** em degradê **Pandora** inclinado acompanhando o canto da caixa, com área de clique confortável e leve destaque no hover.

---

## [1.4.3] - 2026-11-28

### Fixed
- **Conversões PDF ↔ Office 100% silenciosas (`platform/windows/office.rs`):**
  - Implementado guarda RAII `ScopedWordPdfWarningGuard` que suprime temporariamente o aviso modal *"Agora o Word converterá o PDF para um documento do Word editável..."* (`HKCU\Software\Microsoft\Office\<ver>\Word\Options\DisableConvertPdfWarning = 1`) durante a conversão **PDF → Word** e restaura automaticamente a preferência original do usuário ao concluir.
  - Desativados popups de macros (`AutomationSecurity = 3`), confirmação de conversão (`ConfirmConversions = false`), atualização de links no Excel (`AskToUpdateLinks = false`), alertas no PowerPoint (`DisplayAlerts = 1`) e adição aos arquivos recentes (`AddToRecentFiles = false`), com liberação limpa dos objetos COM em `finally`.

---

## [1.4.2] - 2026-11-28

### Changed
- **Notificações flutuantes desativadas (`App.tsx`):**
  - Removida a renderização do `ToastHost` no canto inferior direito para manter a tela limpa e evitar sobreposição com o card exclusivo de resultado e botões da prévia (mantendo `ToastContext` e `ToastHost` preservados no código caso sejam reativados no futuro).

---

## [1.4.1] - 2026-11-28

### Changed
- **Botões isolados de conversão/ação movidos para o cabeçalho ao lado de "Trocar arquivo" / "Adicionar mais":**
  - Em **PDF para Word / PowerPoint / Excel / Markdown**, **Word / PowerPoint / Excel para PDF**, **Reparar PDF**, **Extrair texto de imagem (OCR)**, **Remover metadados** e **Automações**, os botões principais agora ficam integrados no cabeçalho do `DropZoneCard` ao lado de **Trocar arquivo / Adicionar mais**, eliminando botões flutuantes soltos acima da prévia.

---

## [1.4.0] - 2026-11-28

### Added
- **Editor Visual de PDF avançado (`VisualEditPdfWorkspace` + `pdf_engine`):**
  - **Arrastar e redimensionar elementos:** clique e arraste qualquer caixa diretamente sobre a página do PDF para reposicioná-la livremente, e use a alça no canto inferior direito do elemento selecionado para redimensionar.
  - **Controle de camadas (Z-order):** mova elementos **Para frente**, **Para trás**, **Topo** ou **Fundo** pelo painel do elemento selecionado ou pelas setas rápidas na lista — refletido em tempo real na prévia e na ordem exata de gravação no PDF.
  - **Controle de opacidade em tempo real (10%–100%):** ajuste a transparência de qualquer elemento (texto, destaque, caixa, corretivo, imagem e desenho), preservando a nitidez da borda de seleção e gravando `ExtGState` (`ca`/`CA`) nativo no PDF exportado.

---

## [1.3.0] - 2026-11-28

### Changed
- **Tela de resultado exclusiva com botão ← Voltar em todos os módulos:**
  - `JobResultBanner` agora exibe o botão **← Voltar** por padrão em todas as operações concluídas.
  - Em **Editar PDF** (`VisualEditPdfWorkspace`), **Ocultar LGPD** (`VisualRedactPdfWorkspace`), **Assinar PDF** (`VisualSignPdfWorkspace`), **Girar PDF** (`VisualRotatePdfWorkspace`), todas as ferramentas do **PDF Studio** (`PdfStudioView`), **Compactar/Extrair** (`ArchiveView`), **Imagens** (`ImageStudioView`), **Vídeo e Áudio** (`MediaStudioView`), **Utilitários** (`ToolsDataView`), **Automações** (`RecipesView`) e **Dropzone Inteligente** (`SmartGlobalDropzone`), a seção de seleção/edição é ocultada ao concluir o processamento para exibir apenas o resultado limpo com prévia, download e botão **← Voltar**.

---

## [1.2.1] - 2026-11-28

### Changed
- **Checkboxes personalizados em degradê Pandora (`src/index.css`):**
  - Substituído o checkbox nativo do navegador (com o "V" padrão) por um controle switch/pill personalizado em toda a aplicação, usando o mesmo degradê **Pandora** (`#ffb830 → #ff7a18 → #e6481e`) dos botões principais, animação suave de transição, suporte a Light/Dark Mode, anel de foco acessível e variante carmesim para ações destrutivas (exclusão de duplicados).

---

## [1.2.0] - 2026-11-28

### Changed
- **Pré-visualização sempre por último em toda a suíte (`DropZoneCard` + módulos):**
  - `DropZoneCard` agora suporta um slot `children` renderizado entre a fila compacta de arquivos e o painel `UniversalFilePreview`.
  - Em **Comprimir PDF**, **PDF/A**, **Remover/Extrair Páginas**, **Reparar**, **OCR**, **Conversores Office/HTML/Imagens**, **Numeração**, **Marca d'água**, **Recortar**, **Formulários**, **Proteger/Desbloquear**, **Comparar PDF**, **Compactar**, **Imagens**, **Vídeo/Áudio**, **Utilitários (Dados/OCR/Privacidade/Renomeador)** e **Automações**, todas as opções e botões de ação ficam imediatamente visíveis acima da pré-visualização, eliminando a necessidade de rolar a tela ou ocultar a prévia para executar a tarefa.

---

## [1.1.0] - 2026-11-28

### Added
- **Renomeação inline com validação em Dividir PDF (`VisualSplitPdfWorkspace`):**
  - Botão de lápis e suporte a duplo clique em cada parte da barra lateral para renomear o arquivo de saída livremente (extensão `.pdf` aplicada automaticamente).
  - Validação em tempo real contra nomes vazios, caracteres proibidos no Windows (`\ / : * ? " < > |`), nomes terminados em ponto, nomes reservados do sistema (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`), limite de 120 caracteres e nomes duplicados entre as partes.
  - Confirmação visual com ícone de validado na parte, toast de validação e uso automático dos nomes customizados na prévia, no download individual e em **Baixar todas**.
- **Suporte a ações primárias no cabeçalho de `DropZoneCard` (`headerActions`) e modo de download sob demanda em `JobResultBanner` (`backLabel`, `stagedDownloadOnly`).**

### Changed
- **Fluxo de Juntar PDF (`PdfStudioView` + `pdf_merge`):**
  - O botão **Juntar X PDF(s)** agora fica posicionado no cabeçalho ao lado de **+ Adicionar mais**, permanecendo sempre visível sem precisar rolar a página quando a prévia está aberta.
  - Após concluir a união, a lista **Arquivos PDF para juntar** é ocultada para exibir apenas o card do PDF unido com a prévia, botão **Baixar arquivo** e botão **← Voltar**.
  - O arquivo unido é mantido em área temporária interna (`temp/merge_*`) até que o usuário clique explicitamente em **Baixar arquivo**, eliminando gravações automáticas na pasta de origem/`Downloads`.

---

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
- Interface desktop completa em React 19 + Tailwind CSS v4 com identidade visual **Pandora**, Light Mode corporativo padrão + Dark Mode WCAG AA+.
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
- Identidade visual Pandora, ícones multi-resolução Windows, arquitetura documentada (`docs/ARCHITECTURE.md`) e pipelines GitHub Actions CI/CD.
