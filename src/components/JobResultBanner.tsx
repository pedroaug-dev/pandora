import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  TrendingDown,
  X,
} from "lucide-react";
import type { JobTelemetry } from "@/types/pandora";
import {
  api,
  extractErrorMessage,
  formatBytes,
  formatDuration,
  pickFiles,
  pickSaveFile,
} from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { UniversalFilePreview } from "@/components/UniversalFilePreview";

interface JobResultBannerProps {
  job: JobTelemetry | null;
  error: string | null;
  onDismiss: () => void;
  /** Renders an interactive pre-download preview of generated output files (enabled by default). */
  showPreview?: boolean;
  /** When set, shows an explicit Back button in the result header (e.g. "Voltar"). */
  backLabel?: string;
  /** When true, keeps the file staged until the user explicitly clicks "Baixar arquivo" (hides "Abrir pasta" until saved). */
  stagedDownloadOnly?: boolean;
}

export const JobResultBanner: React.FC<JobResultBannerProps> = ({
  job,
  error,
  onDismiss,
  showPreview = true,
  backLabel = "Voltar",
  stagedDownloadOnly = true,
}) => {
  const { pushToast } = useToasts();
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(true);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);

  useEffect(() => {
    setSelectedIdx(0);
    setPreviewOpen(true);
    setDownloadedPath(null);
  }, [job?.id]);

  if (!job && !error) return null;

  if (error) {
    return (
      <div className="banner-danger rounded-xl p-3.5 flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="text-xs font-semibold">Erro na operação</div>
            <p className="text-xs opacity-90 selectable whitespace-pre-wrap">{error}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="p-1 rounded hover:opacity-75 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  }

  if (!job) return null;
  const savedPositive = job.saved_bytes > 0;
  const outputs = job.output_files ?? [];
  const activeOutput = outputs[selectedIdx] ?? outputs[0] ?? null;
  const activeFileName = activeOutput ? activeOutput.split(/[\\/]/).pop() ?? activeOutput : "";

  const handleDownloadSingle = async (srcPath: string) => {
    try {
      const name = srcPath.split(/[\\/]/).pop() ?? "arquivo";
      const dot = name.lastIndexOf(".");
      const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
      const dest = await pickSaveFile({
        title: `Baixar ${name}`,
        defaultPath: name,
        filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined,
      });
      if (!dest) return;
      await api.copyFileTo(srcPath, dest);
      setDownloadedPath(dest);
      pushToast({
        kind: "success",
        title: "Download concluído",
        subtitle: dest.split(/[\\/]/).pop(),
        outputPath: dest,
      });
    } catch (e) {
      pushToast({
        kind: "error",
        title: "Erro ao baixar arquivo",
        subtitle: extractErrorMessage(e),
      });
    }
  };

  const handleDownloadAll = async () => {
    if (outputs.length === 0) return;
    try {
      const dirs = await pickFiles({
        directory: true,
        multiple: false,
        title: "Escolher pasta para baixar todos os arquivos",
      });
      if (!dirs[0]) return;
      const targetDir = dirs[0].replace(/\\+$/, "");
      for (const src of outputs) {
        const name = src.split(/[\\/]/).pop() ?? "arquivo";
        await api.copyFileTo(src, `${targetDir}\\${name}`);
      }
      setDownloadedPath(targetDir);
      pushToast({
        kind: "success",
        title: `${outputs.length} arquivo(s) baixado(s)`,
        subtitle: targetDir,
        outputPath: targetDir,
      });
    } catch (e) {
      pushToast({
        kind: "error",
        title: "Erro ao baixar arquivos",
        subtitle: extractErrorMessage(e),
      });
    }
  };

  return (
    <div className="banner-success rounded-2xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <CheckCircle2 className="w-5 h-5 shrink-0" />
          <div>
            <div className="text-[13px] font-semibold text-main">{job.title}</div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-sub mt-0.5 tabular-nums">
              <span>
                {formatBytes(job.input_bytes)} →{" "}
                <strong className="text-main">{formatBytes(job.output_bytes)}</strong>
              </span>
              {savedPositive && (
                <span className="inline-flex items-center gap-1 font-semibold">
                  <TrendingDown className="w-3.5 h-3.5" />
                  -{job.saved_percent.toFixed(1)}% ({formatBytes(job.saved_bytes)})
                </span>
              )}
              <span className="inline-flex items-center gap-1 text-muted">
                <Clock className="w-3 h-3" />
                {formatDuration(job.duration_ms)}
              </span>
            </div>
            {job.notes && job.notes.length > 0 && (
              <p className="text-[11px] text-sub mt-1 leading-snug">
                {job.notes.join(" • ")}
              </p>
            )}
          </div>
        </div>
        {backLabel ? (
          <button
            type="button"
            onClick={onDismiss}
            className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {backLabel}
          </button>
        ) : (
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 rounded text-muted hover:text-main cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Explicit Download + Reveal + Preview Toggle Bar */}
      {activeOutput && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleDownloadSingle(activeOutput)}
              className="btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {outputs.length > 1 ? `Baixar: ${activeFileName}` : "Baixar arquivo"}
            </button>
            {outputs.length > 1 && (
              <button
                type="button"
                onClick={handleDownloadAll}
                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                Baixar todos ({outputs.length})
              </button>
            )}
            {(!stagedDownloadOnly || downloadedPath) && (
              <button
                type="button"
                onClick={() => api.revealInExplorer(downloadedPath ?? activeOutput)}
                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                Abrir pasta
              </button>
            )}
          </div>

          {showPreview && (
            <button
              type="button"
              onClick={() => setPreviewOpen((v) => !v)}
              className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
            >
              {previewOpen ? (
                <EyeOff className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
              ) : (
                <Eye className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
              )}
              {previewOpen ? "Ocultar prévia" : "Pré-visualizar resultado"}
            </button>
          )}
        </div>
      )}

      {/* Multi-file selector pills when job generated multiple outputs */}
      {showPreview && previewOpen && outputs.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {outputs.slice(0, 16).map((out, idx) => {
            const name = out.split(/[\\/]/).pop() ?? `Arquivo ${idx + 1}`;
            return (
              <button
                key={out}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`px-2.5 py-1 rounded-lg text-[11px] max-w-[200px] truncate cursor-pointer ${
                  idx === selectedIdx ? "tab-btn-active" : "tab-btn"
                }`}
                title={name}
              >
                {idx + 1}. {name}
              </button>
            );
          })}
          {outputs.length > 16 && (
            <span className="text-[11px] text-muted">
              +{outputs.length - 16} arquivo(s)
            </span>
          )}
        </div>
      )}

      {/* Pre-Download Live Output Preview */}
      {showPreview && previewOpen && activeOutput && (
        <div className="pt-1">
          <UniversalFilePreview
            key={`${job.id}_${activeOutput}`}
            filePath={activeOutput}
            fileName={activeFileName}
            badge="Prévia antes do download"
            compactHeightClass="h-[78vh] min-h-[720px] max-h-[960px]"
          />
        </div>
      )}
    </div>
  );
};
