import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  FileText,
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
  /** Optional extra action buttons rendered right beside "Baixar arquivo" (e.g. "+ Adicionar outra assinatura"). */
  extraActions?: React.ReactNode;
}

export const JobResultBanner: React.FC<JobResultBannerProps> = ({
  job,
  error,
  onDismiss,
  showPreview = true,
  backLabel = "Voltar",
  stagedDownloadOnly = true,
  extraActions,
}) => {
  const { pushToast } = useToasts();
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(true);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [downloadedMap, setDownloadedMap] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelectedIdx(0);
    setPreviewOpen(true);
    setDownloadedPath(null);
    setDownloadedMap({});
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
      setDownloadedMap((prev) => ({ ...prev, [srcPath]: dest }));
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
      {activeOutput && outputs.length === 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleDownloadSingle(activeOutput)}
              className="btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Baixar arquivo
            </button>
            {extraActions}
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

      {/* Multi-file individual download & preview list */}
      {outputs.length > 1 && (
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-sub">
              {outputs.length} arquivos gerados — clique para visualizar e baixe cada um separadamente:
            </span>
            {showPreview && (
              <button
                type="button"
                onClick={() => setPreviewOpen((v) => !v)}
                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs cursor-pointer"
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

          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
            {outputs.map((out, idx) => {
              const name = out.split(/[\\/]/).pop() ?? `Arquivo ${idx + 1}`;
              const isSelected = idx === selectedIdx;
              const savedTo = downloadedMap[out];
              return (
                <div
                  key={out}
                  onClick={() => {
                    setSelectedIdx(idx);
                    if (showPreview) setPreviewOpen(true);
                  }}
                  className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl cursor-pointer transition ${
                    isSelected ? "option-card-active" : "surface-card border border-subtle hover:opacity-95"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <div className="w-7 h-7 rounded-lg pill-accent flex items-center justify-center shrink-0">
                      <FileText className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-medium text-main truncate max-w-[340px]" title={name}>
                        {idx + 1}. {name}
                      </span>
                      {showPreview && isSelected && (
                        <span className="pill-accent px-1.5 py-0.5 rounded text-[9px] font-semibold shrink-0">
                          Visualizando
                        </span>
                      )}
                      {savedTo && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9px] font-semibold shrink-0">
                          <Check className="w-2.5 h-2.5" />
                          Baixado
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {savedTo && (
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          api.revealInExplorer(savedTo);
                        }}
                        className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
                      >
                        <FolderOpen className="w-3 h-3 text-[var(--accent-icon)]" />
                        Abrir pasta
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleDownloadSingle(out);
                      }}
                      className="btn-primary inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      {savedTo ? "Baixar novamente" : "Baixar"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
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
