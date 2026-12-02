import React from "react";
import {
  Archive,
  Crop,
  Database,
  EyeOff,
  FileArchive,
  FileCode2,
  FileDiff,
  FileImage,
  FileMinus,
  FileOutput,
  FilePenLine,
  FilePlus2,
  FileSearch,
  FileSpreadsheet,
  FileText,
  FileType2,
  Film,
  FolderOutput,
  FormInput,
  GitMerge,
  Globe,
  Hash,
  Image as ImageIcon,
  Layers,
  Lock,
  Minimize2,
  MonitorUp,
  PenTool,
  Presentation,
  QrCode,
  RotateCw,
  ScanLine,
  ScanText,
  Scissors,
  ShieldCheck,
  Stamp,
  Table2,
  TextCursorInput,
  Unlock,
  Usb,
  Wand2,
  Wrench,
} from "lucide-react";
import type { FileEntryInfo, NavSection } from "@/types/pandora";

export type ToolCategoryId =
  | "organize"
  | "optimize"
  | "to_pdf"
  | "from_pdf"
  | "edit"
  | "security"
  | "archive"
  | "images"
  | "media"
  | "utilities"
  | "system";

export interface ToolCategoryMeta {
  id: ToolCategoryId;
  label: string;
  shortLabel: string;
  tileClass: string;
  isPdfCategory?: boolean;
}

export interface ToolDefinition {
  id: string;
  title: string;
  desc: string;
  category: ToolCategoryId;
  section: NavSection;
  subTab?: string;
  keywords: string[];
  acceptedExtensions: string[];
  icon: React.ReactNode;
}

export const TOOL_CATEGORY_META: Record<ToolCategoryId, ToolCategoryMeta> = {
  organize: {
    id: "organize",
    label: "Organizar PDF",
    shortLabel: "Organizar",
    tileClass: "icon-tile-organize",
    isPdfCategory: true,
  },
  optimize: {
    id: "optimize",
    label: "Otimizar PDF",
    shortLabel: "Otimizar",
    tileClass: "icon-tile-optimize",
    isPdfCategory: true,
  },
  to_pdf: {
    id: "to_pdf",
    label: "Converter em PDF",
    shortLabel: "Para PDF",
    tileClass: "icon-tile-topdf",
    isPdfCategory: true,
  },
  from_pdf: {
    id: "from_pdf",
    label: "Converter de PDF",
    shortLabel: "De PDF",
    tileClass: "icon-tile-frompdf",
    isPdfCategory: true,
  },
  edit: {
    id: "edit",
    label: "Editar PDF",
    shortLabel: "Editar",
    tileClass: "icon-tile-edit",
    isPdfCategory: true,
  },
  security: {
    id: "security",
    label: "Segurança do PDF",
    shortLabel: "Segurança",
    tileClass: "icon-tile-security",
    isPdfCategory: true,
  },
  archive: {
    id: "archive",
    label: "Compactação",
    shortLabel: "Arquivos",
    tileClass: "icon-tile-brand",
  },
  images: {
    id: "images",
    label: "Imagens",
    shortLabel: "Imagens",
    tileClass: "icon-tile-topdf",
  },
  media: {
    id: "media",
    label: "Vídeo e Áudio",
    shortLabel: "Mídia",
    tileClass: "icon-tile-edit",
  },
  utilities: {
    id: "utilities",
    label: "Utilitários",
    shortLabel: "Utilitários",
    tileClass: "icon-tile-frompdf",
  },
  system: {
    id: "system",
    label: "Sistema e Portátil",
    shortLabel: "Sistema",
    tileClass: "icon-tile-brand",
  },
};

export const PDF_CATEGORIES_ORDERED: ToolCategoryMeta[] = [
  TOOL_CATEGORY_META.organize,
  TOOL_CATEGORY_META.optimize,
  TOOL_CATEGORY_META.to_pdf,
  TOOL_CATEGORY_META.from_pdf,
  TOOL_CATEGORY_META.edit,
  TOOL_CATEGORY_META.security,
];

/**
 * Single source of truth (Registry Pattern) for all 43 tools in Pandora.
 * Every tool has a semantically distinct icon (zero ambiguous duplicates)
 * and standardized PT-BR microcopy (max 2 lines).
 */
export const TOOL_REGISTRY: ToolDefinition[] = [
  // ==================== PDF: ORGANIZAR ====================
  {
    id: "merge",
    title: "Juntar PDF",
    desc: "Mesclar vários documentos PDF na ordem desejada",
    category: "organize",
    section: "pdf",
    subTab: "merge",
    keywords: ["unir", "mesclar", "combinar", "merge", "juntar"],
    acceptedExtensions: ["pdf"],
    icon: <GitMerge className="w-5 h-5" />,
  },
  {
    id: "split",
    title: "Dividir PDF",
    desc: "Separar páginas por intervalo ou limite em MB",
    category: "organize",
    section: "pdf",
    subTab: "split",
    keywords: ["separar", "cortar", "fatiar", "pje", "mb", "split"],
    acceptedExtensions: ["pdf"],
    icon: <Scissors className="w-5 h-5" />,
  },
  {
    id: "remove_pages",
    title: "Remover páginas",
    desc: "Excluir páginas específicas de um PDF rapidamente",
    category: "organize",
    section: "pdf",
    subTab: "remove_pages",
    keywords: ["deletar", "apagar", "excluir", "paginas"],
    acceptedExtensions: ["pdf"],
    icon: <FileMinus className="w-5 h-5" />,
  },
  {
    id: "extract_pages",
    title: "Extrair páginas",
    desc: "Salvar páginas selecionadas em um ou mais PDFs",
    category: "organize",
    section: "pdf",
    subTab: "extract_pages",
    keywords: ["extrair", "retirar", "separar", "paginas"],
    acceptedExtensions: ["pdf"],
    icon: <FileOutput className="w-5 h-5" />,
  },
  {
    id: "organize",
    title: "Organizar PDF",
    desc: "Reordenar, girar, duplicar e excluir miniaturas",
    category: "organize",
    section: "pdf",
    subTab: "organize",
    keywords: ["reordenar", "miniaturas", "arrastar", "organizar"],
    acceptedExtensions: ["pdf"],
    icon: <Layers className="w-5 h-5" />,
  },
  {
    id: "scan_pdf",
    title: "Digitalizar para PDF",
    desc: "Converter fotos em documentos com filtro limpo",
    category: "organize",
    section: "pdf",
    subTab: "scan_pdf",
    keywords: ["scanner", "camscanner", "digitalizar", "foto", "documento"],
    acceptedExtensions: ["jpg", "jpeg", "png", "webp", "bmp", "tiff"],
    icon: <ScanLine className="w-5 h-5" />,
  },

  // ==================== PDF: OTIMIZAR ====================
  {
    id: "compress",
    title: "Comprimir PDF",
    desc: "Reduzir o tamanho do arquivo mantendo a nitidez",
    category: "optimize",
    section: "pdf",
    subTab: "compress",
    keywords: ["comprimir", "reduzir", "diminuir", "leve", "email", "otimizar"],
    acceptedExtensions: ["pdf"],
    icon: <Minimize2 className="w-5 h-5" />,
  },
  {
    id: "repair",
    title: "Reparar PDF",
    desc: "Recuperar estrutura e tabelas XRef corrompidas",
    category: "optimize",
    section: "pdf",
    subTab: "repair",
    keywords: ["consertar", "corrompido", "danificado", "recuperar", "reparar"],
    acceptedExtensions: ["pdf"],
    icon: <Wrench className="w-5 h-5" />,
  },
  {
    id: "ocr_pdf",
    title: "OCR PDF",
    desc: "Tornar PDF escaneado pesquisável offline",
    category: "optimize",
    section: "pdf",
    subTab: "ocr_pdf",
    keywords: ["ocr", "reconhecer texto", "pesquisavel", "escaneado"],
    acceptedExtensions: ["pdf"],
    icon: <FileSearch className="w-5 h-5" />,
  },

  // ==================== PDF: CONVERTER EM PDF ====================
  {
    id: "jpg_to_pdf",
    title: "JPG para PDF",
    desc: "Converter imagens JPG, PNG e WebP em PDF",
    category: "to_pdf",
    section: "pdf",
    subTab: "jpg_to_pdf",
    keywords: ["imagem para pdf", "jpg", "png", "foto para pdf"],
    acceptedExtensions: ["jpg", "jpeg", "png", "webp", "bmp", "tiff"],
    icon: <ImageIcon className="w-5 h-5" />,
  },
  {
    id: "word_to_pdf",
    title: "Word para PDF",
    desc: "Converter DOC e DOCX preservando o layout",
    category: "to_pdf",
    section: "pdf",
    subTab: "word_to_pdf",
    keywords: ["doc", "docx", "rtf", "odt", "word"],
    acceptedExtensions: ["doc", "docx", "rtf", "odt"],
    icon: <FilePlus2 className="w-5 h-5" />,
  },
  {
    id: "pptx_to_pdf",
    title: "PowerPoint para PDF",
    desc: "Converter apresentações PPT e PPTX em PDF",
    category: "to_pdf",
    section: "pdf",
    subTab: "pptx_to_pdf",
    keywords: ["ppt", "pptx", "slides", "powerpoint"],
    acceptedExtensions: ["ppt", "pptx"],
    icon: <MonitorUp className="w-5 h-5" />,
  },
  {
    id: "excel_to_pdf",
    title: "Excel para PDF",
    desc: "Converter planilhas XLS e XLSX em PDF",
    category: "to_pdf",
    section: "pdf",
    subTab: "excel_to_pdf",
    keywords: ["xls", "xlsx", "planilha", "excel"],
    acceptedExtensions: ["xls", "xlsx", "xlsm"],
    icon: <Table2 className="w-5 h-5" />,
  },
  {
    id: "html_to_pdf",
    title: "HTML para PDF",
    desc: "Converter páginas web, arquivo HTML ou URL",
    category: "to_pdf",
    section: "pdf",
    subTab: "html_to_pdf",
    keywords: ["html", "url", "web", "pagina", "site"],
    acceptedExtensions: ["html", "htm"],
    icon: <Globe className="w-5 h-5" />,
  },

  // ==================== PDF: CONVERTER DE PDF ====================
  {
    id: "pdf_to_jpg",
    title: "PDF para JPG",
    desc: "Exportar páginas em imagem ou extrair fotos",
    category: "from_pdf",
    section: "pdf",
    subTab: "pdf_to_jpg",
    keywords: ["jpg", "png", "imagens", "exportar", "extrair fotos"],
    acceptedExtensions: ["pdf"],
    icon: <FileImage className="w-5 h-5" />,
  },
  {
    id: "pdf_to_word",
    title: "PDF para Word",
    desc: "Converter PDF para documento .docx editável",
    category: "from_pdf",
    section: "pdf",
    subTab: "pdf_to_word",
    keywords: ["docx", "word", "editavel", "texto"],
    acceptedExtensions: ["pdf"],
    icon: <FileType2 className="w-5 h-5" />,
  },
  {
    id: "pdf_to_pptx",
    title: "PDF para PowerPoint",
    desc: "Transformar páginas em slides .pptx em HD",
    category: "from_pdf",
    section: "pdf",
    subTab: "pdf_to_pptx",
    keywords: ["pptx", "slides", "apresentacao", "powerpoint"],
    acceptedExtensions: ["pdf"],
    icon: <Presentation className="w-5 h-5" />,
  },
  {
    id: "pdf_to_excel",
    title: "PDF para Excel",
    desc: "Extrair tabelas e dados direto para .xlsx",
    category: "from_pdf",
    section: "pdf",
    subTab: "pdf_to_excel",
    keywords: ["xlsx", "planilha", "tabelas", "excel"],
    acceptedExtensions: ["pdf"],
    icon: <FileSpreadsheet className="w-5 h-5" />,
  },
  {
    id: "pdf_to_pdfa",
    title: "PDF para PDF/A",
    desc: "Padrão ISO PDF/A-2b para arquivamento seguro",
    category: "from_pdf",
    section: "pdf",
    subTab: "pdf_to_pdfa",
    keywords: ["pdfa", "pdf/a", "iso", "arquivo", "juridico"],
    acceptedExtensions: ["pdf"],
    icon: <FileArchive className="w-5 h-5" />,
  },
  {
    id: "pdf_to_markdown",
    title: "PDF para Markdown",
    desc: "Extrair texto estruturado em arquivo .md",
    category: "from_pdf",
    section: "pdf",
    subTab: "pdf_to_markdown",
    keywords: ["markdown", "md", "texto", "extrair texto"],
    acceptedExtensions: ["pdf"],
    icon: <FileCode2 className="w-5 h-5" />,
  },

  // ==================== PDF: EDITAR ====================
  {
    id: "rotate",
    title: "Girar PDF",
    desc: "Rotacionar um ou vários PDFs em 90°, 180° ou 270°",
    category: "edit",
    section: "pdf",
    subTab: "rotate",
    keywords: ["girar", "rodar", "rotacionar", "orientacao", "deitado"],
    acceptedExtensions: ["pdf"],
    icon: <RotateCw className="w-5 h-5" />,
  },
  {
    id: "page_numbers",
    title: "Números de página",
    desc: "Numerar páginas com posição e numeração Bates",
    category: "edit",
    section: "pdf",
    subTab: "page_numbers",
    keywords: ["numerar", "paginacao", "bates", "rodape"],
    acceptedExtensions: ["pdf"],
    icon: <Hash className="w-5 h-5" />,
  },
  {
    id: "watermark",
    title: "Marca d'água",
    desc: "Inserir carimbo de texto com opacidade e ângulo",
    category: "edit",
    section: "pdf",
    subTab: "watermark",
    keywords: ["marca dagua", "carimbo", "confidencial", "watermark"],
    acceptedExtensions: ["pdf"],
    icon: <Stamp className="w-5 h-5" />,
  },
  {
    id: "crop",
    title: "Recortar PDF",
    desc: "Ajustar e aparar margens em milímetros",
    category: "edit",
    section: "pdf",
    subTab: "crop",
    keywords: ["cortar margens", "recortar", "crop", "aparar"],
    acceptedExtensions: ["pdf"],
    icon: <Crop className="w-5 h-5" />,
  },
  {
    id: "edit_pdf",
    title: "Editar PDF",
    desc: "Texto, marca-texto, caixas, corretivo, imagens e desenho",
    category: "edit",
    section: "pdf",
    subTab: "edit_pdf",
    keywords: ["editar", "escrever", "anotar", "texto", "marca-texto", "corretivo", "desenho"],
    acceptedExtensions: ["pdf"],
    icon: <FilePenLine className="w-5 h-5" />,
  },
  {
    id: "forms",
    title: "Formulários PDF",
    desc: "Ler e preencher campos interativos AcroForm",
    category: "edit",
    section: "pdf",
    subTab: "forms",
    keywords: ["formulario", "preencher", "campos", "acroform"],
    acceptedExtensions: ["pdf"],
    icon: <FormInput className="w-5 h-5" />,
  },

  // ==================== PDF: SEGURANÇA ====================
  {
    id: "unlock",
    title: "Desbloquear PDF",
    desc: "Remover senha e restrições de impressão e edição",
    category: "security",
    section: "pdf",
    subTab: "unlock",
    keywords: ["desbloquear", "tirar senha", "destravar", "unlock"],
    acceptedExtensions: ["pdf"],
    icon: <Unlock className="w-5 h-5" />,
  },
  {
    id: "protect",
    title: "Proteger PDF",
    desc: "Criptografar documento com senha offline",
    category: "security",
    section: "pdf",
    subTab: "protect",
    keywords: ["proteger", "senha", "criptografar", "bloquear", "cadeado"],
    acceptedExtensions: ["pdf"],
    icon: <Lock className="w-5 h-5" />,
  },
  {
    id: "sign",
    title: "Assinar PDF",
    desc: "Assinatura visual, invisível ou certificado digital A1/A3",
    category: "security",
    section: "pdf",
    subTab: "sign",
    keywords: ["assinar", "assinatura", "invisivel", "rubrica", "contrato", "certificado", "pfx", "p12", "icp"],
    acceptedExtensions: ["pdf"],
    icon: <PenTool className="w-5 h-5" />,
  },
  {
    id: "verify_pdf",
    title: "Validar Assinaturas",
    desc: "Auditar integridade criptográfica e assinaturas visíveis ou invisíveis",
    category: "security",
    section: "pdf",
    subTab: "verify_pdf",
    keywords: [
      "validar",
      "verificar",
      "assinatura",
      "assinaturas",
      "invisivel",
      "integridade",
      "icp",
      "iti",
      "pades",
      "pkcs7",
      "certificado",
      "auditoria",
    ],
    acceptedExtensions: ["pdf"],
    icon: <ShieldCheck className="w-5 h-5" />,
  },
  {
    id: "redact",
    title: "Ocultar PDF (LGPD)",
    desc: "Aplicar tarja preta definitiva em dados sensíveis",
    category: "security",
    section: "pdf",
    subTab: "redact",
    keywords: ["ocultar", "tarja", "censurar", "lgpd", "cpf", "redact"],
    acceptedExtensions: ["pdf"],
    icon: <EyeOff className="w-5 h-5" />,
  },
  {
    id: "compare",
    title: "Comparar PDF",
    desc: "Detectar diferenças linha a linha entre versões",
    category: "security",
    section: "pdf",
    subTab: "compare",
    keywords: ["comparar", "diff", "diferencas", "versoes"],
    acceptedExtensions: ["pdf"],
    icon: <FileDiff className="w-5 h-5" />,
  },

  // ==================== COMPACTAÇÃO ====================
  {
    id: "archive_create",
    title: "Compactar Arquivos",
    desc: "ZIP AES-256, 7z e TAR.GZ com otimização interna",
    category: "archive",
    section: "archive",
    subTab: "create",
    keywords: ["zip", "7z", "compactar", "comprimir pasta", "winrar", "aes"],
    acceptedExtensions: ["*"],
    icon: <Archive className="w-5 h-5" />,
  },
  {
    id: "archive_extract",
    title: "Extrair Compactados",
    desc: "Visualizar conteúdo e extrair ZIP, 7z e TAR.GZ",
    category: "archive",
    section: "archive",
    subTab: "extract",
    keywords: ["descompactar", "extrair", "unzip", "zip", "7z"],
    acceptedExtensions: ["zip", "7z", "gz", "tgz", "tar"],
    icon: <FolderOutput className="w-5 h-5" />,
  },

  // ==================== IMAGENS ====================
  {
    id: "image_studio",
    title: "Converter e Comprimir Imagens",
    desc: "JPG, PNG, WebP, ICO, redimensionar e remover EXIF",
    category: "images",
    section: "images",
    keywords: ["imagem", "foto", "webp", "png", "jpg", "ico", "oxipng", "redimensionar"],
    acceptedExtensions: ["png", "jpg", "jpeg", "webp", "bmp", "tiff", "tif", "gif", "ico"],
    icon: <ImageIcon className="w-5 h-5" />,
  },

  // ==================== VÍDEO E ÁUDIO ====================
  {
    id: "media_convert",
    title: "Converter Vídeo e Áudio",
    desc: "MP4, MP3, limitar MB para envio, cortar e GIF",
    category: "media",
    section: "media",
    keywords: ["video", "audio", "mp4", "mp3", "gif", "ffmpeg", "whatsapp", "cortar"],
    acceptedExtensions: ["mp4", "mkv", "mov", "avi", "webm", "wmv", "mp3", "wav", "flac", "aac", "m4a", "ogg"],
    icon: <Film className="w-5 h-5" />,
  },

  // ==================== UTILITÁRIOS ====================
  {
    id: "tool_data",
    title: "Converter Planilhas e Dados",
    desc: "CSV, Excel, JSON, YAML e XML com acentos corretos",
    category: "utilities",
    section: "tools",
    subTab: "data",
    keywords: ["csv", "xlsx", "json", "yaml", "xml", "utf8", "planilha"],
    acceptedExtensions: ["csv", "tsv", "xlsx", "xls", "ods", "json", "yaml", "yml"],
    icon: <Database className="w-5 h-5" />,
  },
  {
    id: "tool_ocr",
    title: "Extrair Texto (OCR)",
    desc: "Ler texto de imagens ou prints copiados offline",
    category: "utilities",
    section: "tools",
    subTab: "ocr",
    keywords: ["ocr", "print", "imagem para texto", "ler texto"],
    acceptedExtensions: ["png", "jpg", "jpeg", "bmp", "tiff"],
    icon: <ScanText className="w-5 h-5" />,
  },
  {
    id: "tool_privacy",
    title: "Limpar Metadados",
    desc: "Remover autor, EXIF e GPS de PDF, Office e fotos",
    category: "utilities",
    section: "tools",
    subTab: "privacy",
    keywords: ["privacidade", "metadados", "exif", "gps", "lgpd", "limpar"],
    acceptedExtensions: ["pdf", "jpg", "jpeg", "png", "webp", "bmp", "tiff", "docx", "xlsx", "pptx"],
    icon: <ShieldCheck className="w-5 h-5" />,
  },
  {
    id: "tool_duplicates",
    title: "Encontrar Duplicados",
    desc: "Localizar e liberar espaço de arquivos repetidos",
    category: "utilities",
    section: "tools",
    subTab: "duplicates",
    keywords: ["duplicados", "repetidos", "espaco", "blake3", "limpeza"],
    acceptedExtensions: [],
    icon: <FileText className="w-5 h-5" />,
  },
  {
    id: "tool_rename",
    title: "Renomear em Lote",
    desc: "Aplicar prefixo, numeração e substituição em massa",
    category: "utilities",
    section: "tools",
    subTab: "rename",
    keywords: ["renomear", "lote", "batch", "arquivos"],
    acceptedExtensions: ["*"],
    icon: <TextCursorInput className="w-5 h-5" />,
  },
  {
    id: "tool_qr",
    title: "Gerar QR Code",
    desc: "Criar QR Code offline em SVG e PNG de alta nitidez",
    category: "utilities",
    section: "tools",
    subTab: "qr",
    keywords: ["qr", "qrcode", "link", "pix", "wifi"],
    acceptedExtensions: [],
    icon: <QrCode className="w-5 h-5" />,
  },

  // ==================== SISTEMA ====================
  {
    id: "recipes",
    title: "Automações em 1 Clique",
    desc: "Executar fluxos encadeados reutilizáveis",
    category: "system",
    section: "recipes",
    keywords: ["automacao", "receita", "pipeline", "fluxo", "workflow"],
    acceptedExtensions: ["*"],
    icon: <Wand2 className="w-5 h-5" />,
  },
  {
    id: "portable",
    title: "Pendrive e Instalação no PC",
    desc: "Instalar offline no Windows ou clonar no pendrive",
    category: "system",
    section: "portable",
    keywords: ["pendrive", "usb", "instalar", "portatil", "motores"],
    acceptedExtensions: [],
    icon: <Usb className="w-5 h-5" />,
  },
];

export const TOOL_BY_ID = new Map<string, ToolDefinition>(
  TOOL_REGISTRY.map((t) => [t.id, t])
);

export const PDF_TOOLS = TOOL_REGISTRY.filter((t) => t.section === "pdf");

export const FEATURED_PDF_ORDER: string[] = [
  "merge",
  "split",
  "compress",
  "pdf_to_word",
  "pdf_to_pptx",
  "pdf_to_excel",
  "word_to_pdf",
  "pptx_to_pdf",
  "excel_to_pdf",
  "edit_pdf",
  "pdf_to_jpg",
  "jpg_to_pdf",
  "sign",
  "watermark",
  "rotate",
  "html_to_pdf",
  "unlock",
  "protect",
  "organize",
  "pdf_to_pdfa",
  "repair",
  "page_numbers",
  "scan_pdf",
  "ocr_pdf",
  "remove_pages",
  "extract_pages",
  "crop",
  "redact",
  "forms",
  "compare",
  "pdf_to_markdown",
];

export type DetectedFileGroup =
  | "pdf"
  | "image"
  | "office"
  | "media"
  | "archive"
  | "data"
  | "html"
  | "mixed";

export interface SmartActionRecommendation {
  id: string;
  label: string;
  desc: string;
  badge: string;
  tileClass: string;
  icon: React.ReactNode;
  instantAction?:
    | "merge_pdfs"
    | "compress_pdf"
    | "pdf_to_word"
    | "pdf_to_excel"
    | "office_to_pdf"
    | "html_to_pdf"
    | "images_to_pdf"
    | "optimize_images_webp"
    | "scrub_metadata"
    | "archive_smart_zip";
  navigateTo?: { section: NavSection; subTab?: string };
}

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "bmp", "tiff", "tif", "gif", "ico"]);
const OFFICE_EXTS = new Set(["doc", "docx", "rtf", "odt", "xls", "xlsx", "xlsm", "ppt", "pptx"]);
const MEDIA_EXTS = new Set(["mp4", "mkv", "mov", "avi", "webm", "wmv", "flv", "mp3", "wav", "flac", "aac", "m4a", "ogg", "opus"]);
const ARCHIVE_EXTS = new Set(["zip", "7z", "gz", "tgz", "tar"]);
const DATA_EXTS = new Set(["csv", "tsv", "json", "yaml", "yml"]);
const HTML_EXTS = new Set(["html", "htm"]);

export function detectFilesKind(files: FileEntryInfo[]): {
  group: DetectedFileGroup;
  label: string;
} {
  if (files.length === 0) return { group: "mixed", label: "" };
  const hasDir = files.some((f) => f.is_dir);
  if (hasDir) return { group: "mixed", label: "Pastas e arquivos" };

  const exts = files.map((f) => f.extension.toLowerCase());
  const allPdf = exts.every((e) => e === "pdf");
  if (allPdf) {
    return {
      group: "pdf",
      label: files.length > 1 ? `${files.length} documentos PDF` : "Documento PDF",
    };
  }
  if (exts.every((e) => IMAGE_EXTS.has(e))) {
    return {
      group: "image",
      label: files.length > 1 ? `${files.length} imagens` : "Imagem",
    };
  }
  if (exts.every((e) => OFFICE_EXTS.has(e))) {
    return {
      group: "office",
      label: files.length > 1 ? `${files.length} documentos Office` : "Documento Office",
    };
  }
  if (exts.every((e) => MEDIA_EXTS.has(e))) {
    return { group: "media", label: "Mídia (Vídeo / Áudio)" };
  }
  if (exts.every((e) => ARCHIVE_EXTS.has(e))) {
    return { group: "archive", label: "Arquivo compactado" };
  }
  if (exts.every((e) => DATA_EXTS.has(e))) {
    return { group: "data", label: "Planilha / Dados" };
  }
  if (exts.every((e) => HTML_EXTS.has(e))) {
    return { group: "html", label: "Página HTML" };
  }
  return { group: "mixed", label: `${files.length} arquivos mistos` };
}

export function getSmartRecommendations(files: FileEntryInfo[]): SmartActionRecommendation[] {
  const { group } = detectFilesKind(files);
  const count = files.length;

  switch (group) {
    case "pdf":
      return [
        ...(count >= 2
          ? [
              {
                id: "smart_merge",
                label: `Juntar ${count} PDFs agora`,
                desc: "Combina todos na ordem em 1 clique",
                badge: "1 clique",
                tileClass: "icon-tile-organize",
                icon: <GitMerge className="w-4 h-4" />,
                instantAction: "merge_pdfs" as const,
              },
            ]
          : []),
        {
          id: "smart_compress_pdf",
          label: "Comprimir PDF",
          desc: "Reduzir tamanho mantendo nitidez",
          badge: "1 clique",
          tileClass: "icon-tile-optimize",
          icon: <Minimize2 className="w-4 h-4" />,
          instantAction: "compress_pdf",
        },
        {
          id: "smart_pdf_word",
          label: "Converter para Word",
          desc: "Gerar documento .docx editável",
          badge: "1 clique",
          tileClass: "icon-tile-frompdf",
          icon: <FileType2 className="w-4 h-4" />,
          instantAction: "pdf_to_word",
        },
        {
          id: "smart_pdf_split",
          label: "Dividir ou Organizar",
          desc: "Abrir no editor de divisão por MB",
          badge: "Abrir",
          tileClass: "icon-tile-organize",
          icon: <Scissors className="w-4 h-4" />,
          navigateTo: { section: "pdf", subTab: "split" },
        },
        {
          id: "smart_pdf_sign",
          label: "Assinar / Proteger",
          desc: "Assinatura visual, invisível ou certificado A1/A3",
          badge: "Abrir",
          tileClass: "icon-tile-security",
          icon: <PenTool className="w-4 h-4" />,
          navigateTo: { section: "pdf", subTab: "sign" },
        },
        {
          id: "smart_pdf_verify",
          label: "Validar Assinaturas",
          desc: "Auditar integridade criptográfica (visível ou invisível)",
          badge: "Abrir",
          tileClass: "icon-tile-security",
          icon: <ShieldCheck className="w-4 h-4" />,
          navigateTo: { section: "pdf", subTab: "verify_pdf" },
        },
        {
          id: "smart_pdf_scrub",
          label: "Limpar Metadados",
          desc: "Remover autor e propriedades ocultas",
          badge: "1 clique",
          tileClass: "icon-tile-security",
          icon: <ShieldCheck className="w-4 h-4" />,
          instantAction: "scrub_metadata",
        },
      ];

    case "image":
      return [
        {
          id: "smart_img_pdf",
          label: "Converter em PDF",
          desc: "Unir imagens em um PDF A4 limpo",
          badge: "1 clique",
          tileClass: "icon-tile-topdf",
          icon: <FilePlus2 className="w-4 h-4" />,
          instantAction: "images_to_pdf",
        },
        {
          id: "smart_img_webp",
          label: "Otimizar para WebP",
          desc: "Reduzir peso sem perda visual e sem EXIF",
          badge: "1 clique",
          tileClass: "icon-tile-optimize",
          icon: <ImageIcon className="w-4 h-4" />,
          instantAction: "optimize_images_webp",
        },
        {
          id: "smart_img_studio",
          label: "Abrir Estúdio de Imagens",
          desc: "Redimensionar, cortar 3×4, ICO ou scanner",
          badge: "Abrir",
          tileClass: "icon-tile-topdf",
          icon: <Crop className="w-4 h-4" />,
          navigateTo: { section: "images" },
        },
        {
          id: "smart_img_ocr",
          label: "Extrair Texto (OCR)",
          desc: "Ler texto da imagem via Windows OCR",
          badge: "Abrir",
          tileClass: "icon-tile-optimize",
          icon: <ScanText className="w-4 h-4" />,
          navigateTo: { section: "tools", subTab: "ocr" },
        },
        {
          id: "smart_img_scrub",
          label: "Remover EXIF / GPS",
          desc: "Limpar localização e metadados da câmera",
          badge: "1 clique",
          tileClass: "icon-tile-security",
          icon: <ShieldCheck className="w-4 h-4" />,
          instantAction: "scrub_metadata",
        },
      ];

    case "office":
      return [
        {
          id: "smart_office_pdf",
          label: "Converter para PDF",
          desc: "Exportar com fidelidade total offline",
          badge: "1 clique",
          tileClass: "icon-tile-topdf",
          icon: <FilePlus2 className="w-4 h-4" />,
          instantAction: "office_to_pdf",
        },
        {
          id: "smart_office_scrub",
          label: "Limpar Metadados",
          desc: "Remover autor, empresa e histórico",
          badge: "1 clique",
          tileClass: "icon-tile-security",
          icon: <ShieldCheck className="w-4 h-4" />,
          instantAction: "scrub_metadata",
        },
        {
          id: "smart_office_zip",
          label: "Compactar em ZIP",
          desc: "Empacotar arquivos otimizados",
          badge: "1 clique",
          tileClass: "icon-tile-brand",
          icon: <Archive className="w-4 h-4" />,
          instantAction: "archive_smart_zip",
        },
      ];

    case "media":
      return [
        {
          id: "smart_media_open",
          label: "Converter / Comprimir Vídeo",
          desc: "MP4, MP3, reduzir MB ou gerar GIF",
          badge: "Abrir",
          tileClass: "icon-tile-edit",
          icon: <Film className="w-4 h-4" />,
          navigateTo: { section: "media" },
        },
        {
          id: "smart_media_zip",
          label: "Compactar em ZIP",
          desc: "Agrupar arquivos de mídia em pacote",
          badge: "1 clique",
          tileClass: "icon-tile-brand",
          icon: <Archive className="w-4 h-4" />,
          instantAction: "archive_smart_zip",
        },
      ];

    case "archive":
      return [
        {
          id: "smart_arch_extract",
          label: "Extrair ou Visualizar",
          desc: "Inspecionar conteúdo e extrair arquivos",
          badge: "Abrir",
          tileClass: "icon-tile-brand",
          icon: <FolderOutput className="w-4 h-4" />,
          navigateTo: { section: "archive", subTab: "extract" },
        },
      ];

    case "data":
      return [
        {
          id: "smart_data_open",
          label: "Converter Planilha / Dados",
          desc: "CSV, Excel, JSON, YAML e reparo UTF-8",
          badge: "Abrir",
          tileClass: "icon-tile-frompdf",
          icon: <Database className="w-4 h-4" />,
          navigateTo: { section: "tools", subTab: "data" },
        },
      ];

    case "html":
      return [
        {
          id: "smart_html_pdf",
          label: "Converter HTML para PDF",
          desc: "Renderizar página com fidelidade via Edge",
          badge: "1 clique",
          tileClass: "icon-tile-topdf",
          icon: <Globe className="w-4 h-4" />,
          instantAction: "html_to_pdf",
        },
      ];

    default:
      return [
        {
          id: "smart_mix_zip",
          label: "Compactar em ZIP Inteligente",
          desc: "Otimiza imagens/PDFs internos automaticamente",
          badge: "1 clique",
          tileClass: "icon-tile-brand",
          icon: <Archive className="w-4 h-4" />,
          instantAction: "archive_smart_zip",
        },
        {
          id: "smart_mix_archive",
          label: "Opções Avançadas (7z / Senha)",
          desc: "Escolher 7z LZMA2, AES-256 ou dividir MB",
          badge: "Abrir",
          tileClass: "icon-tile-brand",
          icon: <Lock className="w-4 h-4" />,
          navigateTo: { section: "archive", subTab: "create" },
        },
        {
          id: "smart_mix_rename",
          label: "Renomear em Lote",
          desc: "Padronizar nomes e numeração de arquivos",
          badge: "Abrir",
          tileClass: "icon-tile-frompdf",
          icon: <TextCursorInput className="w-4 h-4" />,
          navigateTo: { section: "tools", subTab: "rename" },
        },
      ];
  }
}
