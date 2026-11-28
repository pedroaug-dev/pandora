import React, { useEffect, useMemo, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowRight,
  FileText,
  FolderOpen,
  Plus,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry, NavSection } from "@/types/pandora";
import { api, extractErrorMessage, formatBytes, pickFiles } from "@/services/tauriApi";
import {
  detectFilesKind,
  getSmartRecommendations,
  type SmartActionRecommendation,
} from "@/registry/toolRegistry";
import { useToasts } from "@/context/ToastContext";
import { BatchProgressBar } from "@/components/SkeletonLoader";
import { JobResultBanner } from "@/components/JobResultBanner";

interface SmartGlobalDropzoneProps {
  onHandoffToTool: (section: NavSection, subTab: string | undefined, files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

function siblingPath(firstPath: string, suffix: string, ext: string): string {
  const norm = firstPath.replace(/\//g, "\\");
  const idx = norm.lastIndexOf("\\");
  const dir = idx >= 0 ? norm.slice(0, idx) : "";
  const file = idx >= 0 ? norm.slice(idx + 1) : norm;
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file;
  return dir ? `${dir}\\${stem}${suffix}.${ext}` : `${stem}${suffix}.${ext}`;
}

export const SmartGlobalDropzone: React.FC<SmartGlobalDropzoneProps> = ({
  onHandoffToTool,
  onJobDone,
}) => {
  const [files, setFiles] = useState<FileEntryInfo[]>([]);
  const [dragging, setDragging] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [progress, setProgress] = useState<{ label: string; current: number; total: number } | null>(
    null
  );
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { pushJobToast, pushToast } = useToasts();

  const addPaths = async (rawPaths: string[]) => {
    if (!rawPaths.length) return;
    setInspecting(true);
    setError(null);
    setJob(null);
    try {
      const inspected = await api.inspectFiles(rawPaths);
      setFiles((prev) => {
        const seen = new Set(prev.map((f) => f.path));
        return [...prev, ...inspected.filter((i) => !seen.has(i.path))];
      });
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setInspecting(false);
    }
  };

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    try {
      getCurrentWebview()
        .onDragDropEvent((event) => {
          if (event.payload.type === "enter" || event.payload.type === "over") {
            setDragging(true);
          } else if (event.payload.type === "leave") {
            setDragging(false);
          } else if (event.payload.type === "drop") {
            setDragging(false);
            addPaths(event.payload.paths);
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // Ignore outside Tauri
    }
    return () => {
      unlisten?.();
    };
  }, []);

  const detected = useMemo(() => detectFilesKind(files), [files]);
  const recommendations = useMemo(() => getSmartRecommendations(files), [files]);
  const totalBytes = useMemo(() => files.reduce((a, b) => a + b.size_bytes, 0), [files]);

  const executeRecommendation = async (rec: SmartActionRecommendation) => {
    if (rec.navigateTo) {
      onHandoffToTool(rec.navigateTo.section, rec.navigateTo.subTab, files);
      return;
    }
    if (!rec.instantAction || files.length === 0) return;

    setError(null);
    setJob(null);
    const total = files.length;

    try {
      let lastJob: JobTelemetry | null = null;
      const paths = files.map((f) => f.path);

      switch (rec.instantAction) {
        case "merge_pdfs":
          setProgress({ label: `Unindo ${total} PDFs...`, current: 1, total: 1 });
          lastJob = await api.pdfMerge(paths, null);
          break;

        case "compress_pdf":
          for (let i = 0; i < files.length; i++) {
            setProgress({
              label: `Comprimindo ${files[i].name}...`,
              current: i + 1,
              total,
            });
            lastJob = await api.pdfCompress(files[i].path, {
              preset: "ebook",
              strip_metadata: true,
              prefer_ghostscript: false,
              output_path: null,
            });
          }
          break;

        case "pdf_to_word":
          for (let i = 0; i < files.length; i++) {
            setProgress({
              label: `Convertendo ${files[i].name} para Word...`,
              current: i + 1,
              total,
            });
            lastJob = await api.pdfToWord(files[i].path);
          }
          break;

        case "pdf_to_excel":
          for (let i = 0; i < files.length; i++) {
            setProgress({
              label: `Convertendo ${files[i].name} para Excel...`,
              current: i + 1,
              total,
            });
            lastJob = await api.pdfToExcel(files[i].path);
          }
          break;

        case "office_to_pdf":
          for (let i = 0; i < files.length; i++) {
            setProgress({
              label: `Exportando ${files[i].name} para PDF...`,
              current: i + 1,
              total,
            });
            lastJob = await api.officeToPdf(files[i].path);
          }
          break;

        case "html_to_pdf":
          for (let i = 0; i < files.length; i++) {
            setProgress({
              label: `Renderizando ${files[i].name} para PDF...`,
              current: i + 1,
              total,
            });
            lastJob = await api.htmlToPdf(files[i].path, false, null);
          }
          break;

        case "images_to_pdf":
          setProgress({ label: `Montando PDF com ${total} imagem(ns)...`, current: 1, total: 1 });
          lastJob = await api.pdfFromImages(paths, {
            page_size: "a4",
            margin_mm: 8,
            jpeg_quality: 86,
            scan_enhance: false,
            output_path: siblingPath(files[0].path, "_pdf", "pdf"),
          });
          break;

        case "optimize_images_webp":
          setProgress({ label: `Otimizando ${total} imagem(ns) para WebP...`, current: 1, total: 1 });
          lastJob = await api.imageProcessBatch(paths, {
            target_format: "webp",
            quality: 84,
            png_level: 4,
            max_width: null,
            max_height: null,
            aspect_crop: null,
            rotate_deg: 0,
            flip_horizontal: false,
            flip_vertical: false,
            grayscale: false,
            scan_enhance: false,
            strip_metadata: true,
            output_dir: null,
            suffix: "_web",
          });
          break;

        case "scrub_metadata":
          setProgress({ label: `Removendo metadados de ${total} arquivo(s)...`, current: 1, total: 1 });
          lastJob = await api.privacyScrubMetadata(paths, null);
          break;

        case "archive_smart_zip":
          setProgress({ label: `Compactando ${total} item(ns) com otimização...`, current: 1, total: 1 });
          lastJob = await api.archiveCreate(paths, {
            format: "zip",
            compression_level: 9,
            password: null,
            semantic_optimize: true,
            semantic_jpeg_quality: 82,
            split_volume_mb: null,
            output_path: siblingPath(files[0].path, "_pandora", "zip"),
          });
          break;
      }

      if (lastJob) {
        setJob(lastJob);
        pushJobToast(lastJob);
        onJobDone();
      }
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Falha ao processar", subtitle: msg });
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="space-y-3">
      {!job && (files.length === 0 ? (
        <div
          className={`drop-stage rounded-2xl px-6 py-7 flex flex-col md:flex-row items-center justify-between gap-5 ${
            dragging ? "drop-stage-active" : ""
          }`}
        >
          <div className="flex items-center gap-4 text-left">
            <div className="w-12 h-12 rounded-2xl icon-tile-sunfox flex items-center justify-center shrink-0">
              <UploadCloud className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-semibold text-main">
                  Solte qualquer arquivo ou pasta aqui
                </h2>
                <span className="pill-accent px-2 py-0.5 rounded-md text-[10px] font-semibold">
                  Detecção automática
                </span>
              </div>
              <p className="text-xs text-sub mt-0.5">
                PDF, imagens, Office, vídeos, planilhas ou pastas — o Pandora sugere as ações ideais na hora.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={inspecting}
              onClick={async () => {
                const picked = await pickFiles({ multiple: true, title: "Selecionar arquivos" });
                await addPaths(picked);
              }}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Selecionar arquivos
            </button>
            <button
              type="button"
              disabled={inspecting}
              onClick={async () => {
                const picked = await pickFiles({
                  multiple: true,
                  directory: true,
                  title: "Selecionar pasta",
                });
                await addPaths(picked);
              }}
              className="btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs cursor-pointer"
            >
              <FolderOpen className="w-4 h-4 text-[var(--accent-icon)]" />
              Pasta
            </button>
          </div>
        </div>
      ) : (
        <div
          className={`surface-card rounded-2xl p-5 space-y-4 transition ${
            dragging ? "ring-2 ring-orange-400" : ""
          }`}
        >
          {/* Header with detected type */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-xl pill-accent flex items-center justify-center">
                <Sparkles className="w-4 h-4" />
              </span>
              <div>
                <div className="text-[13px] font-semibold text-main flex items-center gap-2">
                  <span>{detected.label} detectado(s)</span>
                  <span className="text-[11px] font-normal text-muted tabular-nums">
                    • {formatBytes(totalBytes)}
                  </span>
                </div>
                <div className="text-[11px] text-sub">
                  Escolha uma ação recomendada em 1 clique ou abra no editor completo
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const picked = await pickFiles({ multiple: true, title: "Adicionar mais arquivos" });
                  await addPaths(picked);
                }}
                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Adicionar
              </button>
              <button
                type="button"
                onClick={() => {
                  setFiles([]);
                  setJob(null);
                  setError(null);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-muted hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Limpar
              </button>
            </div>
          </div>

          {/* Compact File Chips */}
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {files.map((f, idx) => (
              <span
                key={f.path}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg surface-subtle text-[11px] text-main max-w-[260px]"
              >
                {f.is_dir ? (
                  <FolderOpen className="w-3 h-3 text-[var(--accent-icon)] shrink-0" />
                ) : (
                  <FileText className="w-3 h-3 text-[var(--accent-icon)] shrink-0" />
                )}
                <span className="truncate">{f.name}</span>
                <button
                  type="button"
                  onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-muted hover:text-red-600 cursor-pointer ml-0.5"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>

          {/* Recommended Contextual Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {recommendations.map((rec) => (
              <button
                key={rec.id}
                type="button"
                disabled={Boolean(progress)}
                onClick={() => executeRecommendation(rec)}
                className="tool-tile rounded-xl p-3.5 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50 group"
              >
                <span
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 group-hover:scale-105 transition ${rec.tileClass}`}
                >
                  {rec.icon}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-main truncate">{rec.label}</span>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded surface-subtle text-muted shrink-0">
                      {rec.badge}
                    </span>
                  </div>
                  <div className="text-[11px] text-sub line-clamp-1 mt-0.5">{rec.desc}</div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-muted group-hover:text-[var(--accent-icon)] shrink-0 transition" />
              </button>
            ))}
          </div>
        </div>
      ))}

      {progress && (
        <BatchProgressBar
          label={progress.label}
          current={progress.current}
          total={progress.total}
          indeterminate={progress.total === 1}
        />
      )}

      <JobResultBanner
        job={job}
        error={error}
        onDismiss={() => {
          setJob(null);
          setError(null);
        }}
      />
    </div>
  );
};
