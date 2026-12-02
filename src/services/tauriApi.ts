import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppConfig,
  ArchiveCreateOptions,
  ArchiveInspectResult,
  BatchRenameOptions,
  BatchRenamePreview,
  CertificateInfo,
  DataConvertOptions,
  DuplicateScanResult,
  FileEntryInfo,
  ImageProcessOptions,
  ImagesToPdfOptions,
  InstallOptions,
  InstallReport,
  JobTelemetry,
  LosslessMediaOptions,
  MediaConvertOptions,
  MediaInspectResult,
  OcrResult,
  PageOrderSpec,
  PdfCompressOptions,
  PdfCropOptions,
  PdfDiffResult,
  PdfFormField,
  PdfFormFillItem,
  PdfInspectResult,
  PdfOcrOutput,
  PdfStampOptions,
  PdfVerifySignaturesResult,
  PdfVisualOverlay,
  QrGenerateResult,
  Recipe,
  RenderedPageInput,
  SystemOverview,
} from "@/types/pandora";

export function formatBytes(bytes: number): string {
  const abs = Math.abs(bytes);
  if (abs === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(abs) / Math.log(1024)), units.length - 1);
  const val = abs / Math.pow(1024, i);
  const sign = bytes < 0 ? "-" : "";
  return `${sign}${val.toFixed(i === 0 ? 0 : val >= 100 ? 1 : 2)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m ${rem}s`;
}

export function extractErrorMessage(err: unknown): string {
  if (!err) return "Erro desconhecido.";
  if (typeof err === "string") return err;
  if (typeof err === "object" && err !== null) {
    const obj = err as Record<string, unknown>;
    if (typeof obj.message === "string") return obj.message;
    if (typeof obj.error === "string") return obj.error;
  }
  return String(err);
}

export async function pickFiles(options?: {
  multiple?: boolean;
  directory?: boolean;
  title?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string[]> {
  const selected = await open({
    multiple: options?.multiple ?? true,
    directory: options?.directory ?? false,
    title: options?.title ?? "Selecionar arquivos",
    filters: options?.filters,
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickSaveFile(options: {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string | null> {
  const res = await save({
    title: options.title ?? "Salvar arquivo como",
    defaultPath: options.defaultPath,
    filters: options.filters,
  });
  return res ?? null;
}

export const api = {
  // System & Portable USB
  getSystemOverview: () => invoke<SystemOverview>("get_system_overview"),
  getConfig: () => invoke<AppConfig>("get_config"),
  saveConfig: (config: AppConfig) => invoke<void>("save_config", { config }),
  getHistory: () => invoke<JobTelemetry[]>("get_history"),
  clearHistory: () => invoke<void>("clear_history"),
  getRecipes: () => invoke<Recipe[]>("get_recipes"),
  saveRecipes: (recipes: Recipe[]) => invoke<void>("save_recipes", { recipes }),
  inspectFiles: (paths: string[]) => invoke<FileEntryInfo[]>("inspect_files", { paths }),
  readFileBase64: (path: string) => invoke<string>("read_file_base64", { path }),
  installToPc: (options: InstallOptions) => invoke<InstallReport>("install_to_pc", { options }),
  exportToUsb: (driveLetter: string) =>
    invoke<InstallReport>("export_to_usb", { driveLetter }),
  uninstallFromPc: () => invoke<string>("uninstall_from_pc"),
  toggleContextMenu: (enable: boolean) => invoke<boolean>("toggle_context_menu", { enable }),
  revealInExplorer: (path: string) => invoke<void>("reveal_in_explorer", { path }),
  copyFileTo: (srcPath: string, dstPath: string) =>
    invoke<void>("copy_file_to", { srcPath, dstPath }),
  renderOfficePreviewPdf: (inputPath: string) =>
    invoke<string>("render_office_preview_pdf", { inputPath }),

  // PDF Suite (Complete iLovePDF + Adobe Pro)
  pdfInspect: (path: string) => invoke<PdfInspectResult>("pdf_inspect", { path }),
  pdfMerge: (inputs: string[], outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_merge", { inputs, outputPath: outputPath ?? null }),
  pdfSplit: (args: {
    inputPath: string;
    mode: "ranges" | "every_n" | "max_mb";
    ranges?: string | null;
    everyN?: number | null;
    maxMb?: number | null;
    outputDir?: string | null;
  }) => invoke<JobTelemetry>("pdf_split", args),
  pdfRemovePages: (inputPath: string, pagesExpr: string, outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_remove_pages", {
      inputPath,
      pagesExpr,
      outputPath: outputPath ?? null,
    }),
  pdfExtractPages: (args: {
    inputPath: string;
    pagesExpr: string;
    separateFiles: boolean;
    outputDir?: string | null;
  }) => invoke<JobTelemetry>("pdf_extract_pages", args),
  pdfOrganize: (inputPath: string, specs: PageOrderSpec[], outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_organize", { inputPath, specs, outputPath: outputPath ?? null }),
  pdfRotate: (inputs: string[], angleDeg: number, pageRanges?: string | null) =>
    invoke<JobTelemetry>("pdf_rotate", {
      inputs,
      angleDeg,
      pageRanges: pageRanges ?? null,
    }),
  pdfCrop: (inputPath: string, options: PdfCropOptions) =>
    invoke<JobTelemetry>("pdf_crop", { inputPath, options }),
  pdfRepair: (inputPath: string, outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_repair", { inputPath, outputPath: outputPath ?? null }),
  pdfCompress: (inputPath: string, options: PdfCompressOptions) =>
    invoke<JobTelemetry>("pdf_compress", { inputPath, options }),
  pdfFromImages: (imagePaths: string[], options: ImagesToPdfOptions) =>
    invoke<JobTelemetry>("pdf_from_images", { imagePaths, options }),
  pdfSaveRenderedPages: (args: {
    sourcePdf: string;
    pages: RenderedPageInput[];
    format: "jpg" | "png";
    outputDir?: string | null;
  }) => invoke<JobTelemetry>("pdf_save_rendered_pages", args),
  pdfExtractImages: (inputPath: string, outputDir?: string | null) =>
    invoke<JobTelemetry>("pdf_extract_images", { inputPath, outputDir: outputDir ?? null }),
  pdfExtractText: (inputPath: string) => invoke<string[]>("pdf_extract_text", { inputPath }),
  pdfToWord: (inputPath: string, outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_to_word", { inputPath, outputPath: outputPath ?? null }),
  pdfToPptx: (sourcePdf: string, pages: RenderedPageInput[], outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_to_pptx", {
      sourcePdf,
      pages,
      outputPath: outputPath ?? null,
    }),
  pdfToExcel: (inputPath: string, outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_to_excel", { inputPath, outputPath: outputPath ?? null }),
  pdfToMarkdown: (inputPath: string, outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_to_markdown", { inputPath, outputPath: outputPath ?? null }),
  pdfOcrSearchable: (
    sourcePdf: string,
    pages: RenderedPageInput[],
    language?: string | null
  ) =>
    invoke<PdfOcrOutput>("pdf_ocr_searchable", {
      sourcePdf,
      pages,
      language: language ?? null,
    }),
  pdfFormsInspect: (inputPath: string) =>
    invoke<PdfFormField[]>("pdf_forms_inspect", { inputPath }),
  pdfFormsFill: (
    inputPath: string,
    values: PdfFormFillItem[],
    outputPath?: string | null
  ) =>
    invoke<JobTelemetry>("pdf_forms_fill", {
      inputPath,
      values,
      outputPath: outputPath ?? null,
    }),
  pdfDiff: (fileA: string, fileB: string) => invoke<PdfDiffResult>("pdf_diff", { fileA, fileB }),
  pdfStamp: (inputPath: string, options: PdfStampOptions) =>
    invoke<JobTelemetry>("pdf_stamp", { inputPath, options }),
  pdfAnnotate: (inputPath: string, overlays: PdfVisualOverlay[], outputPath?: string | null) =>
    invoke<JobTelemetry>("pdf_annotate", { inputPath, overlays, outputPath: outputPath ?? null }),
  pdfInspectCertificate: (certPath: string, password: string) =>
    invoke<CertificateInfo>("pdf_inspect_certificate", { certPath, password }),
  pdfListMachineCertificates: () =>
    invoke<CertificateInfo[]>("pdf_list_machine_certificates"),
  pdfVerifySignatures: (path: string) =>
    invoke<PdfVerifySignaturesResult>("pdf_verify_signatures", { path }),
  pdfSignDocument: (args: {
    inputPath: string;
    overlays: PdfVisualOverlay[];
    certPath?: string | null;
    certPassword?: string | null;
    certThumbprint?: string | null;
    reason?: string | null;
    location?: string | null;
    lockDocument?: boolean;
    outputPath?: string | null;
  }) =>
    invoke<JobTelemetry>("pdf_sign_document", {
      inputPath: args.inputPath,
      overlays: args.overlays,
      certPath: args.certPath ?? null,
      certPassword: args.certPassword ?? null,
      certThumbprint: args.certThumbprint ?? null,
      reason: args.reason ?? null,
      location: args.location ?? null,
      lockDocument: args.lockDocument ?? false,
      outputPath: args.outputPath ?? null,
    }),
  pdfProtectUnlock: (args: {
    inputPath: string;
    mode: "protect" | "unlock";
    password: string;
    outputPath?: string | null;
  }) => invoke<JobTelemetry>("pdf_protect_unlock", args),
  officeToPdf: (inputPath: string, outputPath?: string | null) =>
    invoke<JobTelemetry>("office_to_pdf", { inputPath, outputPath: outputPath ?? null }),
  htmlToPdf: (source: string, isRawHtml: boolean, outputPath?: string | null) =>
    invoke<JobTelemetry>("html_to_pdf", {
      source,
      isRawHtml,
      outputPath: outputPath ?? null,
    }),

  // Images
  imageProcessBatch: (inputs: string[], options: ImageProcessOptions) =>
    invoke<JobTelemetry>("image_process_batch", { inputs, options }),

  // Archive & Semantic Compression
  archiveInspect: (path: string) => invoke<ArchiveInspectResult>("archive_inspect", { path }),
  archiveCreate: (inputs: string[], options: ArchiveCreateOptions) =>
    invoke<JobTelemetry>("archive_create", { inputs, options }),
  archiveExtract: (archivePath: string, outputDir: string, password?: string | null) =>
    invoke<JobTelemetry>("archive_extract", { archivePath, outputDir, password }),

  // Media
  mediaProbe: (path: string) => invoke<MediaInspectResult>("media_probe", { path }),
  mediaConvert: (inputPath: string, options: MediaConvertOptions) =>
    invoke<JobTelemetry>("media_convert", { inputPath, options }),
  mediaLossless: (inputPath: string, options: LosslessMediaOptions) =>
    invoke<JobTelemetry>("media_lossless", { inputPath, options }),
  mediaToGif: (args: {
    inputPath: string;
    startSec: number;
    durationSec: number;
    fps: number;
    width: number;
    outputPath?: string | null;
  }) => invoke<JobTelemetry>("media_to_gif", args),

  // Data, Privacy, Duplicates, Rename, QR & OCR
  dataConvert: (inputPath: string, options: DataConvertOptions) =>
    invoke<JobTelemetry>("data_convert", { inputPath, options }),
  privacyScrubMetadata: (inputs: string[], outputDir?: string | null) =>
    invoke<JobTelemetry>("privacy_scrub_metadata", { inputs, outputDir }),
  scanDuplicates: (rootDir: string, minSizeKb: number) =>
    invoke<DuplicateScanResult>("scan_duplicates", { rootDir, minSizeKb }),
  deleteDuplicateFiles: (paths: string[]) =>
    invoke<number>("delete_duplicate_files", { paths }),
  renamePreview: (paths: string[], options: BatchRenameOptions) =>
    invoke<BatchRenamePreview[]>("rename_preview", { paths, options }),
  renameApply: (items: BatchRenamePreview[]) => invoke<number>("rename_apply", { items }),
  qrGenerate: (payload: string, pngOutput?: string | null) =>
    invoke<QrGenerateResult>("qr_generate", { payload, pngOutput }),
  ocrListLanguages: () => invoke<string[]>("ocr_list_languages"),
  ocrImage: (path: string, language?: string | null) =>
    invoke<OcrResult>("ocr_image", { path, language }),
  ocrClipboard: (language?: string | null) => invoke<OcrResult>("ocr_clipboard", { language }),

  // Recipes
  runRecipe: (recipe: Recipe, inputs: string[], outputDir?: string | null) =>
    invoke<JobTelemetry>("run_recipe", { recipe, inputs, outputDir: outputDir ?? null }),
};
