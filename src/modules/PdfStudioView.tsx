import React, { useEffect, useMemo, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Crop,
  FileArchive,
  FileCode2,
  FileDiff,
  FileImage,
  FileMinus,
  FileOutput,
  FileSearch,
  FileText,
  FormInput,
  GitMerge,
  Hash,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Minimize2,
  RotateCw,
  Search,
  Stamp,
  Trash2,
  Unlock,
  Wrench,
} from "lucide-react";
import type {
  FileEntryInfo,
  JobTelemetry,
  PdfDiffResult,
  PdfFormField,
  PdfInspectResult,
  RenderedPageInput,
} from "@/types/pandora";
import {
  api,
  extractErrorMessage,
  formatBytes,
  pickFiles,
  pickSaveFile,
} from "@/services/tauriApi";
import {
  FEATURED_PDF_ORDER,
  PDF_CATEGORIES_ORDERED,
  PDF_TOOLS,
  TOOL_BY_ID,
  TOOL_CATEGORY_META,
  type ToolDefinition,
} from "@/registry/toolRegistry";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { BatchProgressBar, SkeletonThumbGrid } from "@/components/SkeletonLoader";
import { VisualRotatePdfWorkspace } from "@/components/VisualRotatePdfWorkspace";
import { VisualSplitPdfWorkspace } from "@/components/VisualSplitPdfWorkspace";
import { VisualSignPdfWorkspace } from "@/components/VisualSignPdfWorkspace";
import { VisualEditPdfWorkspace } from "@/components/VisualEditPdfWorkspace";
import { VisualRedactPdfWorkspace } from "@/components/VisualRedactPdfWorkspace";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export type PdfToolId =
  | "hub"
  // Organizar PDF
  | "merge"
  | "split"
  | "remove_pages"
  | "extract_pages"
  | "organize"
  | "scan_pdf"
  // Otimizar PDF
  | "compress"
  | "repair"
  | "ocr_pdf"
  // Converter em PDF
  | "jpg_to_pdf"
  | "word_to_pdf"
  | "pptx_to_pdf"
  | "excel_to_pdf"
  | "html_to_pdf"
  // Converter de PDF
  | "pdf_to_jpg"
  | "pdf_to_word"
  | "pdf_to_pptx"
  | "pdf_to_excel"
  | "pdf_to_pdfa"
  | "pdf_to_markdown"
  // Editar PDF
  | "rotate"
  | "page_numbers"
  | "watermark"
  | "crop"
  | "edit_pdf"
  | "forms"
  // Segurança do PDF
  | "unlock"
  | "protect"
  | "sign"
  | "redact"
  | "compare";

interface PdfStudioViewProps {
  initialTab?: string;
  navNonce?: number;
  initialFiles?: FileEntryInfo[];
  onConsumeInitialFiles?: () => void;
  onRecordToolUse?: (toolId: string) => void;
  onJobDone: () => void;
}

interface ThumbItem {
  id: string;
  pageNumber: number;
  rotateDelta: number;
  dataUrl: string;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function renderPdfPagesOffline(
  pdfPath: string,
  options: {
    scale: number;
    mime: "image/jpeg" | "image/png";
    quality?: number;
    maxPages?: number;
    onProgress?: (current: number, total: number) => void;
  }
): Promise<RenderedPageInput[]> {
  const b64 = await api.readFileBase64(pdfPath);
  const bytes = base64ToUint8Array(b64);
  const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
  const total = options.maxPages ? Math.min(pdf.numPages, options.maxPages) : pdf.numPages;
  const results: RenderedPageInput[] = [];

  for (let p = 1; p <= total; p++) {
    options.onProgress?.(p, total);
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: options.scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;

    // White background so transparent PDFs render crisply as JPG/PNG
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const dataUrl =
      options.mime === "image/jpeg"
        ? canvas.toDataURL("image/jpeg", options.quality ?? 0.9)
        : canvas.toDataURL("image/png");

    results.push({
      page_number: p,
      width: canvas.width,
      height: canvas.height,
      image_base64: dataUrl,
    });
  }

  return results;
}

function siblingPdfPath(firstFilePath: string, suffix: string): string {
  const normalized = firstFilePath.replace(/\//g, "\\");
  const lastSlash = normalized.lastIndexOf("\\");
  const dir = lastSlash >= 0 ? normalized.slice(0, lastSlash) : "";
  const fileName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  return dir ? `${dir}\\${stem}${suffix}.pdf` : `${stem}${suffix}.pdf`;
}

export const PdfStudioView: React.FC<PdfStudioViewProps> = ({
  initialTab,
  navNonce,
  initialFiles,
  onConsumeInitialFiles,
  onRecordToolUse,
  onJobDone,
}) => {
  const { pushJobToast, pushToast } = useToasts();
  const resolveInitial = (t?: string): PdfToolId => {
    if (!t) return "hub";
    const found = TOOL_BY_ID.get(t);
    if (found && found.section === "pdf") return found.id as PdfToolId;
    if (t === "studio") return "sign";
    if (t === "stamp") return "watermark";
    if (t === "images") return "jpg_to_pdf";
    if (t === "diff") return "compare";
    if (t === "office_lock") return "word_to_pdf";
    return "hub";
  };

  const [tool, setTool] = useState<PdfToolId>(() => resolveInitial(initialTab));
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [megaMenuOpen, setMegaMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ label: string; current: number; total: number } | null>(
    null
  );
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Merge
  const [mergeFiles, setMergeFiles] = useState<FileEntryInfo[]>([]);

  // Split (visual Adobe workspace)
  const [splitFiles, setSplitFiles] = useState<FileEntryInfo[]>([]);

  // Remove / Extract pages
  const [pageOpFile, setPageOpFile] = useState<FileEntryInfo[]>([]);
  const [pageOpInfo, setPageOpInfo] = useState<PdfInspectResult | null>(null);
  const [pageOpExpr, setPageOpExpr] = useState("1");
  const [extractSeparate, setExtractSeparate] = useState(false);

  // Organize (visual thumbs)
  const [orgFile, setOrgFile] = useState<FileEntryInfo[]>([]);
  const [thumbs, setThumbs] = useState<ThumbItem[]>([]);
  const [loadingThumbs, setLoadingThumbs] = useState(false);

  // Compress / PDF-A
  const [compFiles, setCompFiles] = useState<FileEntryInfo[]>([]);
  const [compPreset, setCompPreset] = useState<"screen" | "ebook" | "prepress" | "lossless">("ebook");
  const [compStripMeta, setCompStripMeta] = useState(true);
  const [compPreferGs, setCompPreferGs] = useState(false);

  // Repair
  const [repairFile, setRepairFile] = useState<FileEntryInfo[]>([]);

  // OCR PDF
  const [ocrFile, setOcrFile] = useState<FileEntryInfo[]>([]);
  const [ocrLangs, setOcrLangs] = useState<string[]>([]);
  const [ocrLang, setOcrLang] = useState("");
  const [ocrText, setOcrText] = useState("");
  const [copiedOcr, setCopiedOcr] = useState(false);

  // Images / Scan to PDF
  const [imgToPdfFiles, setImgToPdfFiles] = useState<FileEntryInfo[]>([]);
  const [pageSize, setPageSize] = useState<"a4" | "letter" | "fit">("a4");
  const [marginMm, setMarginMm] = useState("8");
  const [imgQuality, setImgQuality] = useState(85);
  const [scanEnhance, setScanEnhance] = useState(false);

  // Office -> PDF
  const [officeFiles, setOfficeFiles] = useState<FileEntryInfo[]>([]);

  // HTML -> PDF
  const [htmlMode, setHtmlMode] = useState<"file" | "code" | "url">("file");
  const [htmlFiles, setHtmlFiles] = useState<FileEntryInfo[]>([]);
  const [htmlCode, setHtmlCode] = useState(
    "<!doctype html>\n<html>\n<head><meta charset=\"utf-8\"><style>body{font-family:Segoe UI,sans-serif;padding:32px;}</style></head>\n<body>\n  <h1>Documento Pandora</h1>\n  <p>Conteúdo HTML convertido offline para PDF.</p>\n</body>\n</html>"
  );
  const [htmlUrl, setHtmlUrl] = useState("https://");

  // PDF -> JPG / Word / PPTX / Excel / Markdown
  const [convertPdfFile, setConvertPdfFile] = useState<FileEntryInfo[]>([]);
  const [jpgFormat, setJpgFormat] = useState<"jpg" | "png">("jpg");
  const [jpgScale, setJpgScale] = useState<number>(2.0);
  const [markdownPreview, setMarkdownPreview] = useState("");

  // Rotate PDF (visual Adobe workspace)
  const [rotateFiles, setRotateFiles] = useState<FileEntryInfo[]>([]);

  // Page numbers & Watermark
  const [stampFile, setStampFile] = useState<FileEntryInfo[]>([]);
  const [pageNumFmt, setPageNumFmt] = useState("Página {n} de {total}");
  const [pageNumPos, setPageNumPos] = useState<
    "bottom_center" | "bottom_right" | "bottom_left" | "top_right"
  >("bottom_center");
  const [batesPrefix, setBatesPrefix] = useState("");
  const [batesStart, setBatesStart] = useState("1");
  const [wmText, setWmText] = useState("CONFIDENCIAL");
  const [wmOpacity, setWmOpacity] = useState(0.22);
  const [wmAngle, setWmAngle] = useState(45);
  const [wmSize, setWmSize] = useState(44);

  // Crop PDF
  const [cropFile, setCropFile] = useState<FileEntryInfo[]>([]);
  const [cropInfo, setCropInfo] = useState<PdfInspectResult | null>(null);
  const [cropTop, setCropTop] = useState("10");
  const [cropBottom, setCropBottom] = useState("10");
  const [cropLeft, setCropLeft] = useState("10");
  const [cropRight, setCropRight] = useState("10");
  const [cropRanges, setCropRanges] = useState("");

  // Dedicated Visual Editor / Signer / LGPD Redaction file states
  const [editFiles, setEditFiles] = useState<FileEntryInfo[]>([]);
  const [signFiles, setSignFiles] = useState<FileEntryInfo[]>([]);
  const [redactFiles, setRedactFiles] = useState<FileEntryInfo[]>([]);

  // Forms
  const [formsFile, setFormsFile] = useState<FileEntryInfo[]>([]);
  const [formFields, setFormFields] = useState<PdfFormField[]>([]);
  const [loadingForms, setLoadingForms] = useState(false);

  // Security (Unlock / Protect)
  const [lockFile, setLockFile] = useState<FileEntryInfo[]>([]);
  const [lockPassword, setLockPassword] = useState("");

  // Compare
  const [diffA, setDiffA] = useState<FileEntryInfo[]>([]);
  const [diffB, setDiffB] = useState<FileEntryInfo[]>([]);
  const [diffResult, setDiffResult] = useState<PdfDiffResult | null>(null);

  const openTool = (next: PdfToolId) => {
    setTool(next);
    setMegaMenuOpen(false);
    setError(null);
    setJob(null);
    setProgress(null);
    if (next !== "hub") onRecordToolUse?.(next);
    if (next === "scan_pdf") setScanEnhance(true);
    if (next === "jpg_to_pdf") setScanEnhance(false);
  };

  useEffect(() => {
    openTool(resolveInitial(initialTab));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab, navNonce]);

  // Accept pre-dropped files from Smart Global Dropzone on Início
  useEffect(() => {
    if (!initialFiles || initialFiles.length === 0) return;
    const active = resolveInitial(initialTab);
    if (active === "merge") setMergeFiles(initialFiles);
    else if (active === "split") setSplitFiles(initialFiles.slice(0, 1));
    else if (active === "remove_pages" || active === "extract_pages")
      setPageOpFile(initialFiles.slice(0, 1));
    else if (active === "organize") setOrgFile(initialFiles.slice(0, 1));
    else if (active === "compress" || active === "pdf_to_pdfa")
      setCompFiles(initialFiles.slice(0, 1));
    else if (active === "repair") setRepairFile(initialFiles.slice(0, 1));
    else if (active === "ocr_pdf") setOcrFile(initialFiles.slice(0, 1));
    else if (active === "jpg_to_pdf" || active === "scan_pdf") setImgToPdfFiles(initialFiles);
    else if (active === "word_to_pdf" || active === "pptx_to_pdf" || active === "excel_to_pdf")
      setOfficeFiles(initialFiles.slice(0, 1));
    else if (active === "html_to_pdf") {
      setHtmlMode("file");
      setHtmlFiles(initialFiles.slice(0, 1));
    } else if (
      active === "pdf_to_jpg" ||
      active === "pdf_to_word" ||
      active === "pdf_to_pptx" ||
      active === "pdf_to_excel" ||
      active === "pdf_to_markdown"
    )
      setConvertPdfFile(initialFiles.slice(0, 1));
    else if (active === "rotate") setRotateFiles(initialFiles);
    else if (active === "page_numbers" || active === "watermark")
      setStampFile(initialFiles.slice(0, 1));
    else if (active === "crop") setCropFile(initialFiles.slice(0, 1));
    else if (active === "edit_pdf") setEditFiles(initialFiles.slice(0, 1));
    else if (active === "sign") setSignFiles(initialFiles.slice(0, 1));
    else if (active === "redact") setRedactFiles(initialFiles.slice(0, 1));
    else if (active === "forms") setFormsFile(initialFiles.slice(0, 1));
    else if (active === "protect" || active === "unlock") setLockFile(initialFiles.slice(0, 1));
    else if (active === "compare") {
      setDiffA(initialFiles.slice(0, 1));
      if (initialFiles[1]) setDiffB([initialFiles[1]]);
    }
    onConsumeInitialFiles?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFiles, initialTab]);

  useEffect(() => {
    if (tool === "ocr_pdf" && ocrLangs.length === 0) {
      api
        .ocrListLanguages()
        .then((langs) => {
          setOcrLangs(langs);
          if (langs.length > 0 && !ocrLang) setOcrLang(langs[0]);
        })
        .catch(() => {});
    }
  }, [tool, ocrLangs.length, ocrLang]);

  useEffect(() => {
    if (pageOpFile[0]) {
      api.pdfInspect(pageOpFile[0].path).then(setPageOpInfo).catch(() => setPageOpInfo(null));
    } else {
      setPageOpInfo(null);
    }
  }, [pageOpFile]);

  useEffect(() => {
    if (cropFile[0]) {
      api.pdfInspect(cropFile[0].path).then(setCropInfo).catch(() => setCropInfo(null));
    } else {
      setCropInfo(null);
    }
  }, [cropFile]);

  useEffect(() => {
    if (!formsFile[0]) {
      setFormFields([]);
      return;
    }
    setLoadingForms(true);
    setError(null);
    api
      .pdfFormsInspect(formsFile[0].path)
      .then(setFormFields)
      .catch((e) => setError(extractErrorMessage(e)))
      .finally(() => setLoadingForms(false));
  }, [formsFile]);

  useEffect(() => {
    let cancelled = false;
    async function loadThumbs() {
      if (!orgFile[0]) {
        setThumbs([]);
        return;
      }
      setLoadingThumbs(true);
      setError(null);
      try {
        const b64 = await api.readFileBase64(orgFile[0].path);
        const bytes = base64ToUint8Array(b64);
        const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
        const maxPreview = Math.min(pdf.numPages, 60);
        const items: ThumbItem[] = [];
        for (let p = 1; p <= maxPreview; p++) {
          if (cancelled) return;
          const page = await pdf.getPage(p);
          const vp = page.getViewport({ scale: 0.35 });
          const canvas = document.createElement("canvas");
          canvas.width = vp.width;
          canvas.height = vp.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            items.push({
              id: `p_${p}_${Math.random().toString(36).slice(2, 6)}`,
              pageNumber: p,
              rotateDelta: 0,
              dataUrl: canvas.toDataURL("image/jpeg", 0.78),
            });
          }
        }
        if (!cancelled) setThumbs(items);
      } catch (e) {
        if (!cancelled) setError(extractErrorMessage(e));
      } finally {
        if (!cancelled) setLoadingThumbs(false);
      }
    }
    loadThumbs();
    return () => {
      cancelled = true;
    };
  }, [orgFile]);

  const runAction = async (
    fn: () => Promise<JobTelemetry>,
    options?: { stagedOnly?: boolean }
  ) => {
    setBusy(true);
    setError(null);
    setJob(null);
    setProgress(null);
    try {
      const res = await fn();
      setJob(res);
      if (options?.stagedOnly) {
        pushToast({
          kind: "success",
          title: res.title,
          subtitle: "Pronto para pré-visualizar e baixar",
          durationMs: res.duration_ms,
        });
      } else {
        pushJobToast(res);
      }
      onJobDone();
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro na operação PDF", subtitle: msg });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const visibleGridTools = useMemo(() => {
    const q = searchQuery
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    const ordered = FEATURED_PDF_ORDER.map((id) => TOOL_BY_ID.get(id)).filter(
      (t): t is ToolDefinition => Boolean(t)
    );
    return ordered.filter((item) => {
      if (activeCategory !== "all" && item.category !== activeCategory) return false;
      if (!q) return true;
      const cat = TOOL_CATEGORY_META[item.category];
      const hay = `${item.title} ${item.desc} ${cat.label} ${item.keywords.join(" ")}`
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
      return hay.includes(q);
    });
  }, [activeCategory, searchQuery]);

  const currentToolDef = tool !== "hub" ? TOOL_BY_ID.get(tool) : undefined;
  const currentCatMeta = currentToolDef ? TOOL_CATEGORY_META[currentToolDef.category] : undefined;

  return (
    <div className="space-y-5 relative">
      {/* Top Bar */}
      {tool === "hub" ? (
        <div className="hero-surface rounded-2xl p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-bold text-main tracking-tight">
                Todas as ferramentas de PDF
              </h1>
              <p className="text-xs text-sub mt-1">
                31 ferramentas completas no formato direto que você conhece — rápidas, limpas e 100% offline.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar ferramenta..."
                  className="field-input w-full pl-8 pr-3 py-1.5 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={() => setMegaMenuOpen((v) => !v)}
                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                Índice rápido
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${megaMenuOpen ? "rotate-180" : ""}`}
                />
              </button>
            </div>
          </div>

          {/* Category Filter Pill Strip */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setActiveCategory("all")}
              className={`px-3.5 py-1.5 rounded-full text-xs cursor-pointer ${
                activeCategory === "all" ? "tab-btn-active" : "tab-btn"
              }`}
            >
              Todas ({PDF_TOOLS.length})
            </button>
            {PDF_CATEGORIES_ORDERED.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setActiveCategory(cat.id)}
                className={`px-3.5 py-1.5 rounded-full text-xs cursor-pointer ${
                  activeCategory === cat.id ? "tab-btn-active" : "tab-btn"
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-subtle">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => openTool("hub")}
              className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Todas as ferramentas
            </button>
            {currentToolDef && currentCatMeta && (
              <div className="flex items-center gap-3">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${currentCatMeta.tileClass}`}
                >
                  {currentToolDef.icon}
                </div>
                <div>
                  <h1 className="text-base font-bold text-main leading-tight">
                    {currentToolDef.title}
                  </h1>
                  <p className="text-xs text-sub">{currentToolDef.desc}</p>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setMegaMenuOpen((v) => !v)}
            className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
          >
            <LayoutGrid className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
            Trocar ferramenta
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${megaMenuOpen ? "rotate-180" : ""}`}
            />
          </button>
        </div>
      )}

      {/* iLovePDF-Style 6-Column Quick Mega-Menu Popover */}
      {megaMenuOpen && (
        <div className="surface-elevated rounded-2xl p-5 shadow-xl border border-[var(--border-strong)] toast-enter">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            {PDF_CATEGORIES_ORDERED.map((cat) => {
              const items = PDF_TOOLS.filter((t) => t.category === cat.id);
              return (
                <div key={cat.id} className="space-y-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-muted pb-1 border-b border-subtle">
                    {cat.label}
                  </div>
                  <div className="space-y-0.5">
                    {items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => openTool(item.id as PdfToolId)}
                        className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-xs transition cursor-pointer ${
                          tool === item.id
                            ? "pill-accent font-semibold"
                            : "text-sub hover:bg-[var(--bg-hover)] hover:text-main"
                        }`}
                      >
                        <span
                          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 [&>svg]:w-3 [&>svg]:h-3 ${cat.tileClass}`}
                        >
                          {item.icon}
                        </span>
                        <span className="truncate">{item.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Real Per-Page Progress Bar (or busy feedback for background Rust ops) */}
      {progress ? (
        <BatchProgressBar
          label={progress.label}
          current={progress.current}
          total={progress.total}
          indeterminate={progress.total <= 1}
        />
      ) : busy ? (
        <BatchProgressBar
          label={`Processando ${currentToolDef?.title ?? "PDF"}...`}
          current={1}
          total={1}
          indeterminate
        />
      ) : null}

      <JobResultBanner
        job={job}
        error={error}
        stagedDownloadOnly={tool === "merge"}
        onDismiss={() => {
          setJob(null);
          setError(null);
        }}
      />

      {tool === "ocr_pdf" && job && ocrText && (
        <div className="surface-card rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-main">Texto reconhecido</span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(ocrText);
                setCopiedOcr(true);
                setTimeout(() => setCopiedOcr(false), 1800);
              }}
              className="btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer"
            >
              {copiedOcr ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedOcr ? "Copiado" : "Copiar texto"}
            </button>
          </div>
          <textarea
            readOnly
            value={ocrText}
            rows={8}
            className="field-input w-full p-3 text-xs font-mono"
          />
        </div>
      )}

      {/* ==================== UNIFIED INVITING iLovePDF CARD GRID ==================== */}
      {tool === "hub" && (
        <div>
          {visibleGridTools.length === 0 ? (
            <div className="surface-card rounded-2xl p-10 text-center text-xs text-muted">
              Nenhuma ferramenta encontrada para &ldquo;{searchQuery}&rdquo;.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              {visibleGridTools.map((item) => {
                const cat = TOOL_CATEGORY_META[item.category];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openTool(item.id as PdfToolId)}
                    className="tool-tile rounded-2xl p-5 text-left flex flex-col justify-between gap-4 cursor-pointer group"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 group-hover:scale-105 transition ${cat.tileClass}`}
                      >
                        {item.icon}
                      </div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted px-2 py-0.5 rounded-md surface-subtle">
                        {cat.shortLabel}
                      </span>
                    </div>
                    <div>
                      <div className="text-[14px] font-semibold text-main leading-snug">
                        {item.title}
                      </div>
                      <div className="text-xs text-sub mt-1 leading-relaxed line-clamp-2">
                        {item.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!job && (
        <>
      {/* ==================== 1. JUNTAR PDF ==================== */}
      {tool === "merge" && (
        <div className="space-y-4">
          <DropZoneCard
            title="Arquivos PDF para juntar"
            subtitle="Adicione 2 ou mais arquivos e ajuste a ordem com as setas"
            files={mergeFiles}
            onChange={setMergeFiles}
            multiple
            reorderable
            filters={[{ name: "PDF", extensions: ["pdf"] }]}
            headerActions={
              <button
                type="button"
                disabled={busy || mergeFiles.length < 2}
                onClick={() =>
                  runAction(
                    () =>
                      api.pdfMerge(
                        mergeFiles.map((f) => f.path),
                        null
                      ),
                    { stagedOnly: true }
                  )
                }
                className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitMerge className="w-3.5 h-3.5" />}
                Juntar {mergeFiles.length} PDF(s)
              </button>
            }
          />
        </div>
      )}

      {/* ==================== 2. DIVIDIR PDF (VISUAL ADOBE ANTES/DEPOIS) ==================== */}
      {tool === "split" && (
        <VisualSplitPdfWorkspace
          files={splitFiles}
          onChangeFiles={setSplitFiles}
          onJobDone={onJobDone}
        />
      )}

      {/* ==================== 3. REMOVER / EXTRAIR PÁGINAS ==================== */}
      {(tool === "remove_pages" || tool === "extract_pages") && (
        <DropZoneCard
          title={tool === "remove_pages" ? "PDF para remover páginas" : "PDF para extrair páginas"}
          files={pageOpFile}
          onChange={setPageOpFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          {pageOpInfo && (
            <div className="px-4 py-2.5 rounded-lg pill-accent text-xs flex flex-wrap gap-4 tabular-nums">
              <span><strong>{pageOpInfo.page_count}</strong> páginas no total</span>
              <span><strong>{formatBytes(pageOpInfo.size_bytes)}</strong></span>
            </div>
          )}

          <div className="surface-card rounded-xl p-4 space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-main block">
                {tool === "remove_pages"
                  ? "Páginas a excluir (ex.: 2, 5-8)"
                  : "Páginas a extrair (ex.: 1-3, 7)"}
              </label>
              <input
                type="text"
                value={pageOpExpr}
                onChange={(e) => setPageOpExpr(e.target.value)}
                placeholder="1-3, 5"
                className="field-input w-full px-3 py-2 text-xs"
              />
            </div>

            {tool === "extract_pages" && (
              <label className="inline-flex items-center gap-2 text-xs text-sub cursor-pointer">
                <input
                  type="checkbox"
                  checked={extractSeparate}
                  onChange={(e) => setExtractSeparate(e.target.checked)}
                  className="accent-orange-500"
                />
                Salvar cada página extraída como um arquivo PDF separado
              </label>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy || pageOpFile.length === 0 || !pageOpExpr.trim()}
                onClick={() =>
                  runAction(() =>
                    tool === "remove_pages"
                      ? api.pdfRemovePages(pageOpFile[0].path, pageOpExpr)
                      : api.pdfExtractPages({
                          inputPath: pageOpFile[0].path,
                          pagesExpr: pageOpExpr,
                          separateFiles: extractSeparate,
                          outputDir: null,
                        })
                  )
                }
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : tool === "remove_pages" ? (
                  <FileMinus className="w-4 h-4" />
                ) : (
                  <FileOutput className="w-4 h-4" />
                )}
                {tool === "remove_pages" ? "Remover páginas" : "Extrair páginas"}
              </button>
            </div>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 4. ORGANIZAR PDF (VISUAL) ==================== */}
      {tool === "organize" && (
        <div className="space-y-4">
          <DropZoneCard
            title="Organizar páginas do PDF"
            subtitle="Reordenar, girar, duplicar ou excluir páginas visualmente"
            files={orgFile}
            onChange={setOrgFile}
            multiple={false}
            showPreview={false}
            filters={[{ name: "PDF", extensions: ["pdf"] }]}
          />

          {loadingThumbs && (
            <div className="surface-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs text-sub">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-icon)]" />
                Renderizando miniaturas das páginas...
              </div>
              <SkeletonThumbGrid count={10} />
            </div>
          )}

          {thumbs.length > 0 && (
            <div className="surface-card rounded-xl p-4 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-sub tabular-nums">
                  <strong className="text-main">{thumbs.length}</strong> página(s)
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(() =>
                      api.pdfOrganize(
                        orgFile[0].path,
                        thumbs.map((t) => ({
                          page_number: t.pageNumber,
                          rotate_delta: t.rotateDelta,
                        }))
                      )
                    )
                  }
                  className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Layers className="w-4 h-4" />}
                  Salvar PDF organizado
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 max-h-[440px] overflow-y-auto pr-1">
                {thumbs.map((t, idx) => (
                  <div
                    key={t.id}
                    className="rounded-lg p-2 surface-subtle flex flex-col items-center gap-2"
                  >
                    <div className="w-full h-36 bg-zinc-200/70 dark:bg-zinc-900 rounded overflow-hidden flex items-center justify-center p-1">
                      <img
                        src={t.dataUrl}
                        alt={`Pág ${t.pageNumber}`}
                        style={{ transform: `rotate(${t.rotateDelta}deg)` }}
                        className="max-h-full max-w-full object-contain transition-transform"
                      />
                    </div>
                    <div className="text-[11px] text-sub tabular-nums">
                      Pág. {idx + 1} <span className="text-muted">(orig. {t.pageNumber})</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title="Mover para esquerda"
                        disabled={idx === 0}
                        onClick={() => {
                          const c = [...thumbs];
                          [c[idx - 1], c[idx]] = [c[idx], c[idx - 1]];
                          setThumbs(c);
                        }}
                        className="btn-secondary p-1 rounded disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowLeft className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        title="Mover para direita"
                        disabled={idx === thumbs.length - 1}
                        onClick={() => {
                          const c = [...thumbs];
                          [c[idx + 1], c[idx]] = [c[idx], c[idx + 1]];
                          setThumbs(c);
                        }}
                        className="btn-secondary p-1 rounded disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        title="Girar 90°"
                        onClick={() =>
                          setThumbs((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, rotateDelta: (item.rotateDelta + 90) % 360 } : item
                            )
                          )
                        }
                        className="pill-accent p-1 rounded cursor-pointer"
                      >
                        <RotateCw className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        title="Duplicar"
                        onClick={() => {
                          const c = [...thumbs];
                          c.splice(idx + 1, 0, {
                            ...t,
                            id: `dup_${Date.now()}_${Math.random()}`,
                          });
                          setThumbs(c);
                        }}
                        className="btn-secondary p-1 rounded cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        title="Excluir"
                        disabled={thumbs.length <= 1}
                        onClick={() => setThumbs((prev) => prev.filter((_, i) => i !== idx))}
                        className="btn-secondary p-1 rounded text-red-600 disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== 5. COMPRIMIR PDF / PDF-A ==================== */}
      {(tool === "compress" || tool === "pdf_to_pdfa") && (
        <DropZoneCard
          title={tool === "compress" ? "Selecionar PDF para comprimir" : "Selecionar PDF para PDF/A-2b"}
          files={compFiles}
          onChange={setCompFiles}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          <div className="surface-card rounded-xl p-4 space-y-4">
            {tool === "compress" && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {(
                  [
                    ["screen", "Máxima", "Menor tamanho"],
                    ["ebook", "Recomendada", "Equilíbrio ideal"],
                    ["prepress", "Alta qualidade", "Para impressão"],
                    ["lossless", "Sem perda", "Estrutura limpa"],
                  ] as const
                ).map(([id, label, desc]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setCompPreset(id)}
                    className={`text-left p-3 rounded-lg cursor-pointer ${
                      compPreset === id ? "option-card-active" : "option-card"
                    }`}
                  >
                    <div className="text-xs font-semibold text-main">{label}</div>
                    <div className="text-[11px] text-muted mt-0.5">{desc}</div>
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1 border-t border-subtle">
              <div className="flex flex-wrap items-center gap-4 text-xs text-sub">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={compStripMeta}
                    onChange={(e) => setCompStripMeta(e.target.checked)}
                    className="accent-orange-500"
                  />
                  Remover metadados
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={compPreferGs}
                    onChange={(e) => setCompPreferGs(e.target.checked)}
                    className="accent-orange-500"
                  />
                  Usar Ghostscript (se disponível)
                </label>
              </div>

              <button
                type="button"
                disabled={busy || compFiles.length === 0}
                onClick={() =>
                  runAction(() =>
                    api.pdfCompress(compFiles[0].path, {
                      preset: tool === "pdf_to_pdfa" ? "pdfa" : compPreset,
                      strip_metadata: compStripMeta,
                      prefer_ghostscript: compPreferGs,
                      output_path: null,
                    })
                  )
                }
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : tool === "pdf_to_pdfa" ? (
                  <FileArchive className="w-4 h-4" />
                ) : (
                  <Minimize2 className="w-4 h-4" />
                )}
                {tool === "pdf_to_pdfa" ? "Converter para PDF/A-2b" : "Comprimir PDF"}
              </button>
            </div>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 6. REPARAR PDF ==================== */}
      {tool === "repair" && (
        <DropZoneCard
          title="Selecionar PDF danificado ou corrompido"
          subtitle="Remove bytes inválidos do cabeçalho e reconstrói tabela XRef e páginas"
          files={repairFile}
          onChange={setRepairFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
          headerActions={
            <button
              type="button"
              disabled={busy || repairFile.length === 0}
              onClick={() => runAction(() => api.pdfRepair(repairFile[0].path))}
              className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wrench className="w-3.5 h-3.5" />}
              Reparar PDF
            </button>
          }
        />
      )}

      {/* ==================== 7. OCR PDF (PESQUISÁVEL OFFLINE) ==================== */}
      {tool === "ocr_pdf" && (
        <DropZoneCard
          title="PDF escaneado para reconhecimento de texto (OCR)"
          subtitle="Incorpora camada pesquisável offline usando o motor OCR nativo do Windows"
          files={ocrFile}
          onChange={(f) => {
            setOcrFile(f);
            setOcrText("");
          }}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          <div className="surface-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-sub">Idioma OCR:</span>
              <select
                value={ocrLang}
                onChange={(e) => setOcrLang(e.target.value)}
                className="field-input px-2.5 py-1.5 text-xs"
              >
                <option value="">Automático (Windows)</option>
                {ocrLangs.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={busy || ocrFile.length === 0}
              onClick={async () => {
                setBusy(true);
                setError(null);
                setJob(null);
                setOcrText("");
                try {
                  const rendered = await renderPdfPagesOffline(ocrFile[0].path, {
                    scale: 2.0,
                    mime: "image/png",
                    onProgress: (cur, tot) =>
                      setProgress({
                        label: `Preparando página ${cur} de ${tot} para OCR...`,
                        current: cur,
                        total: tot,
                      }),
                  });
                  setProgress({
                    label: `Executando OCR offline em ${rendered.length} página(s)...`,
                    current: rendered.length,
                    total: rendered.length,
                  });
                  const res = await api.pdfOcrSearchable(
                    ocrFile[0].path,
                    rendered,
                    ocrLang || null
                  );
                  setJob(res.telemetry);
                  pushJobToast(res.telemetry);
                  setOcrText(res.full_text);
                  onJobDone();
                } catch (e) {
                  const msg = extractErrorMessage(e);
                  setError(msg);
                  pushToast({ kind: "error", title: "Falha no OCR", subtitle: msg });
                } finally {
                  setBusy(false);
                  setProgress(null);
                }
              }}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSearch className="w-4 h-4" />}
              Aplicar OCR e gerar PDF pesquisável
            </button>
          </div>

          {ocrText && (
            <div className="surface-card rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-main">Texto reconhecido</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(ocrText);
                    setCopiedOcr(true);
                    setTimeout(() => setCopiedOcr(false), 1800);
                  }}
                  className="btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer"
                >
                  {copiedOcr ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedOcr ? "Copiado" : "Copiar texto"}
                </button>
              </div>
              <textarea
                readOnly
                value={ocrText}
                rows={8}
                className="field-input w-full p-3 text-xs font-mono"
              />
            </div>
          )}
        </DropZoneCard>
      )}

      {/* ==================== 8. JPG / DIGITALIZAR PARA PDF ==================== */}
      {(tool === "jpg_to_pdf" || tool === "scan_pdf") && (
        <DropZoneCard
          title={tool === "scan_pdf" ? "Fotos do documento para digitalizar" : "Imagens para converter em PDF"}
          subtitle="Ordene as páginas com as setas"
          files={imgToPdfFiles}
          onChange={setImgToPdfFiles}
          multiple
          reorderable
          filters={[{ name: "Imagens", extensions: ["jpg", "jpeg", "png", "webp", "bmp", "tiff"] }]}
        >
          <div className="surface-card rounded-xl p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="text-muted block mb-1">Formato da página</label>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(e.target.value as "a4" | "letter" | "fit")}
                  className="field-input w-full px-2.5 py-1.5"
                >
                  <option value="a4">A4</option>
                  <option value="letter">Carta</option>
                  <option value="fit">Ajustar à imagem</option>
                </select>
              </div>
              <div>
                <label className="text-muted block mb-1">Margem (mm)</label>
                <input
                  type="number"
                  min="0"
                  max="40"
                  value={marginMm}
                  onChange={(e) => setMarginMm(e.target.value)}
                  className="field-input w-full px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Qualidade: {imgQuality}%</label>
                <input
                  type="range"
                  min="50"
                  max="98"
                  value={imgQuality}
                  onChange={(e) => setImgQuality(Number(e.target.value))}
                  className="w-full accent-orange-500 mt-1.5"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-subtle">
              <label className="inline-flex items-center gap-2 text-xs text-sub cursor-pointer">
                <input
                  type="checkbox"
                  checked={scanEnhance}
                  onChange={(e) => setScanEnhance(e.target.checked)}
                  className="accent-orange-500"
                />
                Aplicar filtro de documento escaneado (contraste e fundo branco)
              </label>

              <button
                type="button"
                disabled={busy || imgToPdfFiles.length === 0}
                onClick={() =>
                  runAction(() =>
                    api.pdfFromImages(
                      imgToPdfFiles.map((f) => f.path),
                      {
                        page_size: pageSize,
                        margin_mm: parseFloat(marginMm) || 0,
                        jpeg_quality: imgQuality,
                        scan_enhance: scanEnhance,
                        output_path: siblingPdfPath(
                          imgToPdfFiles[0].path,
                          tool === "scan_pdf" ? "_digitalizado" : "_pdf"
                        ),
                      }
                    )
                  )
                }
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
                Gerar PDF
              </button>
            </div>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 9. WORD / PPTX / EXCEL PARA PDF ==================== */}
      {(tool === "word_to_pdf" || tool === "pptx_to_pdf" || tool === "excel_to_pdf") && (
        <DropZoneCard
          title={
            tool === "word_to_pdf"
              ? "Selecionar documento Word"
              : tool === "pptx_to_pdf"
              ? "Selecionar apresentação PowerPoint"
              : "Selecionar planilha Excel"
          }
          files={officeFiles}
          onChange={setOfficeFiles}
          multiple={false}
          filters={[
            tool === "word_to_pdf"
              ? { name: "Word", extensions: ["doc", "docx", "rtf", "odt"] }
              : tool === "pptx_to_pdf"
              ? { name: "PowerPoint", extensions: ["ppt", "pptx"] }
              : { name: "Excel", extensions: ["xls", "xlsx", "xlsm"] },
          ]}
          headerActions={
            <button
              type="button"
              disabled={busy || officeFiles.length === 0}
              onClick={() => runAction(() => api.officeToPdf(officeFiles[0].path))}
              className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              Converter para PDF
            </button>
          }
        />
      )}

      {/* ==================== 10. HTML PARA PDF ==================== */}
      {tool === "html_to_pdf" && (
        <div className="space-y-4">
          <div className="surface-card rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["file", "Arquivo .html"],
                    ["code", "Código HTML"],
                    ["url", "Endereço URL"],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setHtmlMode(m)}
                    className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                      htmlMode === m ? "tab-btn-active" : "tab-btn"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={
                  busy ||
                  (htmlMode === "file" && htmlFiles.length === 0) ||
                  (htmlMode === "code" && !htmlCode.trim()) ||
                  (htmlMode === "url" && !htmlUrl.trim())
                }
                onClick={() =>
                  runAction(() =>
                    api.htmlToPdf(
                      htmlMode === "file"
                        ? htmlFiles[0].path
                        : htmlMode === "code"
                        ? htmlCode
                        : htmlUrl.trim(),
                      htmlMode === "code",
                      null
                    )
                  )
                }
                className="btn-primary inline-flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCode2 className="w-4 h-4" />}
                Converter para PDF
              </button>
            </div>

            {htmlMode === "file" && (
              <DropZoneCard
                title="Selecionar arquivo HTML"
                files={htmlFiles}
                onChange={setHtmlFiles}
                multiple={false}
                filters={[{ name: "HTML", extensions: ["html", "htm"] }]}
              />
            )}

            {htmlMode === "code" && (
              <textarea
                value={htmlCode}
                onChange={(e) => setHtmlCode(e.target.value)}
                rows={9}
                className="field-input w-full p-3 text-xs font-mono"
              />
            )}

            {htmlMode === "url" && (
              <input
                type="url"
                value={htmlUrl}
                onChange={(e) => setHtmlUrl(e.target.value)}
                placeholder="https://exemplo.com.br"
                className="field-input w-full px-3 py-2 text-xs"
              />
            )}
          </div>
        </div>
      )}

      {/* ==================== 11. PDF PARA JPG ==================== */}
      {tool === "pdf_to_jpg" && (
        <DropZoneCard
          title="Selecionar PDF para converter em imagens"
          files={convertPdfFile}
          onChange={setConvertPdfFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          <div className="surface-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-sub">Formato:</span>
                <select
                  value={jpgFormat}
                  onChange={(e) => setJpgFormat(e.target.value as "jpg" | "png")}
                  className="field-input px-2.5 py-1.5"
                >
                  <option value="jpg">JPG</option>
                  <option value="png">PNG</option>
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-sub">Qualidade:</span>
                <select
                  value={jpgScale}
                  onChange={(e) => setJpgScale(Number(e.target.value))}
                  className="field-input px-2.5 py-1.5"
                >
                  <option value={1.5}>Normal (150 DPI)</option>
                  <option value={2.0}>Alta (200 DPI)</option>
                  <option value={2.5}>Ultra (250 DPI)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || convertPdfFile.length === 0}
                onClick={async () => {
                  try {
                    const dirs = await pickFiles({
                      directory: true,
                      multiple: false,
                      title: "Pasta para extrair imagens embutidas",
                    });
                    if (!dirs[0]) return;
                    await runAction(() => api.pdfExtractImages(convertPdfFile[0].path, dirs[0]));
                  } catch (e) {
                    setError(extractErrorMessage(e));
                  }
                }}
                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs cursor-pointer"
              >
                Extrair imagens embutidas
              </button>
              <button
                type="button"
                disabled={busy || convertPdfFile.length === 0}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  setJob(null);
                  try {
                    const pages = await renderPdfPagesOffline(convertPdfFile[0].path, {
                      scale: jpgScale,
                      mime: jpgFormat === "png" ? "image/png" : "image/jpeg",
                      quality: 0.92,
                      onProgress: (cur, tot) =>
                        setProgress({
                          label: `Renderizando página ${cur} de ${tot}...`,
                          current: cur,
                          total: tot,
                        }),
                    });
                    setProgress({
                      label: "Salvando imagens no disco...",
                      current: pages.length,
                      total: pages.length,
                    });
                    const res = await api.pdfSaveRenderedPages({
                      sourcePdf: convertPdfFile[0].path,
                      pages,
                      format: jpgFormat,
                      outputDir: null,
                    });
                    setJob(res);
                    pushJobToast(res);
                    onJobDone();
                  } catch (e) {
                    const msg = extractErrorMessage(e);
                    setError(msg);
                    pushToast({ kind: "error", title: "Falha ao converter PDF", subtitle: msg });
                  } finally {
                    setBusy(false);
                    setProgress(null);
                  }
                }}
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileImage className="w-4 h-4" />}
                Converter páginas em {jpgFormat.toUpperCase()}
              </button>
            </div>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 12. PDF PARA WORD / PPTX / EXCEL / MARKDOWN ==================== */}
      {(tool === "pdf_to_word" ||
        tool === "pdf_to_pptx" ||
        tool === "pdf_to_excel" ||
        tool === "pdf_to_markdown") && (
        <DropZoneCard
          title="Selecionar arquivo PDF"
          files={convertPdfFile}
          onChange={(f) => {
            setConvertPdfFile(f);
            setMarkdownPreview("");
          }}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
          headerActions={
            <>
              {tool === "pdf_to_markdown" && (
                <button
                  type="button"
                  disabled={busy || convertPdfFile.length === 0}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      const pages = await api.pdfExtractText(convertPdfFile[0].path);
                      setMarkdownPreview(
                        pages.map((p, i) => `## Página ${i + 1}\n\n${p.trim()}`).join("\n\n")
                      );
                    } catch (e) {
                      setError(extractErrorMessage(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
                >
                  Visualizar texto
                </button>
              )}

              <button
                type="button"
                disabled={busy || convertPdfFile.length === 0}
                onClick={async () => {
                  if (tool === "pdf_to_word") {
                    await runAction(() => api.pdfToWord(convertPdfFile[0].path));
                  } else if (tool === "pdf_to_excel") {
                    await runAction(() => api.pdfToExcel(convertPdfFile[0].path));
                  } else if (tool === "pdf_to_markdown") {
                    await runAction(() => api.pdfToMarkdown(convertPdfFile[0].path));
                  } else {
                    setBusy(true);
                    setError(null);
                    setJob(null);
                    try {
                      const pages = await renderPdfPagesOffline(convertPdfFile[0].path, {
                        scale: 2.0,
                        mime: "image/jpeg",
                        quality: 0.9,
                        onProgress: (cur, tot) =>
                          setProgress({
                            label: `Gerando slide ${cur} de ${tot}...`,
                            current: cur,
                            total: tot,
                          }),
                      });
                      setProgress({
                        label: "Montando apresentação .pptx...",
                        current: pages.length,
                        total: pages.length,
                      });
                      const res = await api.pdfToPptx(convertPdfFile[0].path, pages);
                      setJob(res);
                      pushJobToast(res);
                      onJobDone();
                    } catch (e) {
                      const msg = extractErrorMessage(e);
                      setError(msg);
                      pushToast({ kind: "error", title: "Falha ao gerar PowerPoint", subtitle: msg });
                    } finally {
                      setBusy(false);
                      setProgress(null);
                    }
                  }
                }}
                className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                {tool === "pdf_to_word"
                  ? "Converter para Word (.docx)"
                  : tool === "pdf_to_pptx"
                  ? "Converter para PowerPoint (.pptx)"
                  : tool === "pdf_to_excel"
                  ? "Converter para Excel (.xlsx)"
                  : "Salvar como Markdown (.md)"}
              </button>
            </>
          }
        >
          {markdownPreview && (
            <div className="surface-card rounded-xl p-4">
              <textarea
                readOnly
                value={markdownPreview}
                rows={10}
                className="field-input w-full p-3 text-xs font-mono"
              />
            </div>
          )}
        </DropZoneCard>
      )}

      {/* ==================== 13. GIRAR PDF (VISUAL ADOBE) ==================== */}
      {tool === "rotate" && (
        <VisualRotatePdfWorkspace
          files={rotateFiles}
          onChangeFiles={setRotateFiles}
          onJobDone={onJobDone}
        />
      )}

      {/* ==================== 14. NÚMEROS DE PÁGINA ==================== */}
      {tool === "page_numbers" && (
        <DropZoneCard
          title="Selecionar PDF para numerar páginas"
          files={stampFile}
          onChange={setStampFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          <div className="surface-card rounded-xl p-4 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-muted block mb-1">Formato do texto</label>
                <input
                  type="text"
                  value={pageNumFmt}
                  onChange={(e) => setPageNumFmt(e.target.value)}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Posição na página</label>
                <select
                  value={pageNumPos}
                  onChange={(e) =>
                    setPageNumPos(
                      e.target.value as
                        | "bottom_center"
                        | "bottom_right"
                        | "bottom_left"
                        | "top_right"
                    )
                  }
                  className="field-input w-full px-2.5 py-1.5"
                >
                  <option value="bottom_center">Rodapé — Centro</option>
                  <option value="bottom_right">Rodapé — Direita</option>
                  <option value="bottom_left">Rodapé — Esquerda</option>
                  <option value="top_right">Cabeçalho — Direita</option>
                </select>
              </div>
              <div>
                <label className="text-muted block mb-1">Prefixo Bates jurídico (opcional)</label>
                <input
                  type="text"
                  value={batesPrefix}
                  onChange={(e) => setBatesPrefix(e.target.value)}
                  placeholder="Ex.: PROC-"
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Número inicial Bates</label>
                <input
                  type="number"
                  min="1"
                  value={batesStart}
                  onChange={(e) => setBatesStart(e.target.value)}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy || stampFile.length === 0}
                onClick={() =>
                  runAction(() =>
                    api.pdfStamp(stampFile[0].path, {
                      watermark_text: null,
                      watermark_opacity: 0.25,
                      watermark_angle: 45,
                      watermark_size: 40,
                      add_page_numbers: true,
                      page_number_format: pageNumFmt,
                      page_number_position: pageNumPos,
                      bates_prefix: batesPrefix.trim() || null,
                      bates_start: parseInt(batesStart, 10) || 1,
                      bates_digits: 5,
                      output_path: null,
                    })
                  )
                }
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Hash className="w-4 h-4" />}
                Inserir números de página
              </button>
            </div>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 15. MARCA D'ÁGUA ==================== */}
      {tool === "watermark" && (
        <DropZoneCard
          title="Selecionar PDF para aplicar marca d'água"
          files={stampFile}
          onChange={setStampFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          <div className="surface-card rounded-xl p-4 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-muted block mb-1">Texto da marca d'água</label>
                <input
                  type="text"
                  value={wmText}
                  onChange={(e) => setWmText(e.target.value)}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">
                  Opacidade ({Math.round(wmOpacity * 100)}%)
                </label>
                <input
                  type="range"
                  min="0.08"
                  max="0.85"
                  step="0.02"
                  value={wmOpacity}
                  onChange={(e) => setWmOpacity(Number(e.target.value))}
                  className="w-full accent-orange-500 mt-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Ângulo ({wmAngle}°)</label>
                <input
                  type="number"
                  min="-90"
                  max="90"
                  value={wmAngle}
                  onChange={(e) => setWmAngle(Number(e.target.value))}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Tamanho da fonte ({wmSize} pt)</label>
                <input
                  type="number"
                  min="14"
                  max="110"
                  value={wmSize}
                  onChange={(e) => setWmSize(Number(e.target.value))}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy || stampFile.length === 0 || !wmText.trim()}
                onClick={() =>
                  runAction(() =>
                    api.pdfStamp(stampFile[0].path, {
                      watermark_text: wmText.trim(),
                      watermark_opacity: wmOpacity,
                      watermark_angle: wmAngle,
                      watermark_size: wmSize,
                      add_page_numbers: false,
                      page_number_format: null,
                      page_number_position: null,
                      bates_prefix: null,
                      bates_start: null,
                      bates_digits: null,
                      output_path: null,
                    })
                  )
                }
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Stamp className="w-4 h-4" />}
                Aplicar marca d'água
              </button>
            </div>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 16. RECORTAR PDF ==================== */}
      {tool === "crop" && (
        <DropZoneCard
          title="Selecionar PDF para recortar margens"
          files={cropFile}
          onChange={setCropFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          {cropInfo && cropInfo.pages[0] && (
            <div className="px-4 py-2.5 rounded-lg pill-accent text-xs flex flex-wrap gap-4 tabular-nums">
              <span><strong>{cropInfo.page_count}</strong> páginas</span>
              <span>
                Dimensão atual:{" "}
                <strong>
                  {Math.round(cropInfo.pages[0].width_pt / 2.83465)} ×{" "}
                  {Math.round(cropInfo.pages[0].height_pt / 2.83465)} mm
                </strong>
              </span>
            </div>
          )}
          <div className="surface-card rounded-xl p-4 space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="text-muted block mb-1">Topo (mm)</label>
                <input
                  type="number"
                  min="0"
                  value={cropTop}
                  onChange={(e) => setCropTop(e.target.value)}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Base (mm)</label>
                <input
                  type="number"
                  min="0"
                  value={cropBottom}
                  onChange={(e) => setCropBottom(e.target.value)}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Esquerda (mm)</label>
                <input
                  type="number"
                  min="0"
                  value={cropLeft}
                  onChange={(e) => setCropLeft(e.target.value)}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
              <div>
                <label className="text-muted block mb-1">Direita (mm)</label>
                <input
                  type="number"
                  min="0"
                  value={cropRight}
                  onChange={(e) => setCropRight(e.target.value)}
                  className="field-input w-full px-3 py-1.5"
                />
              </div>
            </div>
            <div>
              <label className="text-muted block mb-1">Páginas (vazio = todas)</label>
              <input
                type="text"
                value={cropRanges}
                onChange={(e) => setCropRanges(e.target.value)}
                placeholder="Ex.: 1-5"
                className="field-input w-full px-3 py-1.5"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy || cropFile.length === 0}
                onClick={() =>
                  runAction(() =>
                    api.pdfCrop(cropFile[0].path, {
                      top_mm: parseFloat(cropTop) || 0,
                      bottom_mm: parseFloat(cropBottom) || 0,
                      left_mm: parseFloat(cropLeft) || 0,
                      right_mm: parseFloat(cropRight) || 0,
                      page_ranges: cropRanges.trim() || null,
                      output_path: null,
                    })
                  )
                }
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Crop className="w-4 h-4" />}
                Recortar PDF
              </button>
            </div>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 17A. EDITAR PDF (EXCLUSIVO) ==================== */}
      {tool === "edit_pdf" && (
        <VisualEditPdfWorkspace
          files={editFiles}
          onChangeFiles={setEditFiles}
          onJobDone={onJobDone}
        />
      )}

      {/* ==================== 17B. ASSINAR PDF (DESENHO EXPANDIDO + CERTIFICADO DIGITAL) ==================== */}
      {tool === "sign" && (
        <VisualSignPdfWorkspace
          files={signFiles}
          onChangeFiles={setSignFiles}
          onJobDone={onJobDone}
        />
      )}

      {/* ==================== 17C. OCULTAR PDF (LGPD EXCLUSIVO) ==================== */}
      {tool === "redact" && (
        <VisualRedactPdfWorkspace
          files={redactFiles}
          onChangeFiles={setRedactFiles}
          onJobDone={onJobDone}
        />
      )}

      {/* ==================== 18. FORMULÁRIOS PDF ==================== */}
      {tool === "forms" && (
        <DropZoneCard
          title="Selecionar formulário PDF interativo"
          files={formsFile}
          onChange={setFormsFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          {loadingForms && (
            <div className="flex items-center gap-2 text-xs text-sub">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-icon)]" />
              Lendo campos do formulário...
            </div>
          )}

          {formsFile.length > 0 && !loadingForms && (
            <div className="surface-card rounded-xl p-4 space-y-4">
              {formFields.length === 0 ? (
                <p className="text-xs text-muted">
                  Este PDF não possui campos AcroForm interativos. Use &ldquo;Editar PDF&rdquo; para digitar texto sobre a página.
                </p>
              ) : (
                <>
                  <div className="text-xs text-sub">
                    <strong className="text-main">{formFields.length}</strong> campo(s) detectado(s)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-80 overflow-y-auto pr-1">
                    {formFields.map((field, idx) => (
                      <div key={`${field.name}_${idx}`} className="text-xs">
                        <label className="text-muted block mb-1 truncate" title={field.name}>
                          {field.name}
                        </label>
                        {field.field_type === "checkbox" ? (
                          <label className="inline-flex items-center gap-2 cursor-pointer py-1">
                            <input
                              type="checkbox"
                              checked={
                                field.value.toLowerCase() === "yes" ||
                                field.value.toLowerCase() === "true" ||
                                field.value === "1"
                              }
                              onChange={(e) =>
                                setFormFields((prev) =>
                                  prev.map((f, i) =>
                                    i === idx
                                      ? { ...f, value: e.target.checked ? "Yes" : "Off" }
                                      : f
                                  )
                                )
                              }
                              className="accent-orange-500"
                            />
                            Marcado
                          </label>
                        ) : (
                          <input
                            type="text"
                            value={field.value}
                            onChange={(e) =>
                              setFormFields((prev) =>
                                prev.map((f, i) =>
                                  i === idx ? { ...f, value: e.target.value } : f
                                )
                              )
                            }
                            className="field-input w-full px-3 py-1.5"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(() =>
                          api.pdfFormsFill(
                            formsFile[0].path,
                            formFields.map((f) => ({ name: f.name, value: f.value }))
                          )
                        )
                      }
                      className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
                    >
                      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FormInput className="w-4 h-4" />}
                      Salvar formulário preenchido
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </DropZoneCard>
      )}

      {/* ==================== 19. PROTEGER / DESBLOQUEAR PDF ==================== */}
      {(tool === "protect" || tool === "unlock") && (
        <DropZoneCard
          title={tool === "protect" ? "Selecionar PDF para proteger com senha" : "Selecionar PDF para desbloquear"}
          files={lockFile}
          onChange={setLockFile}
          multiple={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        >
          <div className="surface-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex-1 min-w-[220px]">
              <label className="text-xs text-muted block mb-1">
                {tool === "protect"
                  ? "Nova senha de abertura"
                  : "Senha atual (deixe vazio para remover apenas restrições)"}
              </label>
              <input
                type="password"
                value={lockPassword}
                onChange={(e) => setLockPassword(e.target.value)}
                placeholder={tool === "protect" ? "Digite a senha" : "Senha (opcional)"}
                className="field-input w-full px-3 py-1.5 text-xs"
              />
            </div>

            <button
              type="button"
              disabled={busy || lockFile.length === 0 || (tool === "protect" && !lockPassword)}
              onClick={() =>
                runAction(() =>
                  api.pdfProtectUnlock({
                    inputPath: lockFile[0].path,
                    mode: tool === "protect" ? "protect" : "unlock",
                    password: lockPassword,
                  })
                )
              }
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer self-end"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : tool === "protect" ? (
                <Lock className="w-4 h-4" />
              ) : (
                <Unlock className="w-4 h-4" />
              )}
              {tool === "protect" ? "Proteger PDF" : "Desbloquear PDF"}
            </button>
          </div>
        </DropZoneCard>
      )}

      {/* ==================== 20. COMPARAR PDF ==================== */}
      {tool === "compare" && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy || diffA.length === 0 || diffB.length === 0}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const res = await api.pdfDiff(diffA[0].path, diffB[0].path);
                  setDiffResult(res);
                } catch (e) {
                  setError(extractErrorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDiff className="w-4 h-4" />}
              Comparar documentos
            </button>
          </div>

          {diffResult && (
            <div className="surface-card rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap gap-4 text-xs tabular-nums">
                <span>Similaridade: <strong className="text-main">{diffResult.similarity_percent}%</strong></span>
                <span>Páginas alteradas: <strong className="text-main">{diffResult.changed_pages}</strong></span>
                <span>Versão A: {diffResult.pages_a} pág.</span>
                <span>Versão B: {diffResult.pages_b} pág.</span>
              </div>
              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {diffResult.diffs
                  .filter((d) => d.status !== "same")
                  .map((d) => (
                    <div key={d.page_number} className="rounded-lg p-3 surface-subtle space-y-1.5 text-xs">
                      <div className="font-semibold text-main">
                        Página {d.page_number} — {d.status}
                      </div>
                      {d.removed_lines.map((l, i) => (
                        <div key={`r${i}`} className="text-red-700 dark:text-red-400 font-mono">
                          - {l}
                        </div>
                      ))}
                      {d.added_lines.map((l, i) => (
                        <div key={`a${i}`} className="text-emerald-700 dark:text-emerald-400 font-mono">
                          + {l}
                        </div>
                      ))}
                    </div>
                  ))}
                {diffResult.changed_pages === 0 && (
                  <div className="text-xs text-emerald-600 dark:text-emerald-400">
                    Nenhuma diferença textual encontrada entre os dois documentos.
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <DropZoneCard
              title="PDF Original (Versão A)"
              files={diffA}
              onChange={setDiffA}
              multiple={false}
              filters={[{ name: "PDF", extensions: ["pdf"] }]}
            />
            <DropZoneCard
              title="PDF Revisado (Versão B)"
              files={diffB}
              onChange={setDiffB}
              multiple={false}
              filters={[{ name: "PDF", extensions: ["pdf"] }]}
            />
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
