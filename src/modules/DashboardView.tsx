import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Clock,
  Cpu,
  FolderOpen,
  HardDrive,
  Search,
  Trash2,
  TrendingDown,
  Usb,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry, NavSection, SystemOverview } from "@/types/pandora";
import { api, formatBytes, formatDuration } from "@/services/tauriApi";
import {
  TOOL_BY_ID,
  TOOL_CATEGORY_META,
  type ToolDefinition,
} from "@/registry/toolRegistry";
import { SmartGlobalDropzone } from "@/components/SmartGlobalDropzone";

interface DashboardViewProps {
  overview: SystemOverview | null;
  history: JobTelemetry[];
  loading?: boolean;
  recentIds: string[];
  onOpenPalette: () => void;
  onNavigate: (section: NavSection, subTab?: string, toolId?: string) => void;
  onHandoffToTool: (section: NavSection, subTab: string | undefined, files: FileEntryInfo[]) => void;
  onRefresh: () => void;
}

type HomeCategory = "all" | "pdf" | "files" | "media";

const HOME_FEATURED_IDS: Record<HomeCategory, string[]> = {
  all: [
    "merge",
    "split",
    "compress",
    "pdf_to_word",
    "sign",
    "jpg_to_pdf",
    "protect",
    "archive_create",
    "image_studio",
    "media_convert",
    "tool_ocr",
    "tool_privacy",
  ],
  pdf: [
    "merge",
    "split",
    "compress",
    "pdf_to_word",
    "pdf_to_jpg",
    "rotate",
    "sign",
    "protect",
  ],
  files: ["archive_create", "archive_extract", "image_studio", "tool_privacy", "tool_duplicates", "tool_rename"],
  media: ["media_convert", "tool_ocr", "tool_data", "tool_qr"],
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  overview,
  history,
  loading = false,
  recentIds,
  onOpenPalette,
  onNavigate,
  onHandoffToTool,
  onRefresh,
}) => {
  const [filter, setFilter] = useState<HomeCategory>("all");

  const visibleTools = useMemo(() => {
    return HOME_FEATURED_IDS[filter]
      .map((id) => TOOL_BY_ID.get(id))
      .filter((t): t is ToolDefinition => Boolean(t));
  }, [filter]);

  const recentTools = useMemo(() => {
    return recentIds
      .map((id) => TOOL_BY_ID.get(id))
      .filter((t): t is ToolDefinition => Boolean(t));
  }, [recentIds]);

  const handleClearHistory = async () => {
    await api.clearHistory();
    onRefresh();
  };

  return (
    <div className="space-y-6">
      {/* Executive Pandora Horizon Hero Header */}
      <div className="hero-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <img
              src="/pandora-logo.svg"
              alt="Pandora"
              className="w-12 h-12 rounded-2xl shadow-sm shrink-0 dark:hidden"
            />
            <img
              src="/pandora-logo-dark.svg"
              alt="Pandora"
              className="w-12 h-12 rounded-2xl shadow-sm shrink-0 hidden dark:block"
            />
            <div>
              <h1 className="text-xl font-bold text-main tracking-tight">
                Todas as ferramentas que você precisa, em um só lugar
              </h1>
              <p className="text-xs text-sub mt-0.5">
                PDF completo, compactação inteligente, imagens, mídia e utilitários — 100% offline e portátil.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenPalette}
              className="btn-secondary inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
              Buscar
              <kbd className="px-1.5 py-0.5 rounded surface-subtle text-[10px] font-mono text-muted">
                Ctrl K
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => onNavigate("pdf")}
              className="btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs cursor-pointer"
            >
              31 ferramentas PDF
              <ArrowRight className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate("portable")}
              className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs cursor-pointer"
            >
              <Usb className="w-3.5 h-3.5" />
              {overview?.runtime_mode === "installed_local"
                ? "Copiar para Pendrive"
                : overview?.update_available_for_pc
                ? "Atualizar neste PC"
                : "Instalar neste PC"}
            </button>
          </div>
        </div>

        {/* Inline System Status Strip */}
        <div className="flex flex-wrap items-center gap-2.5 pt-3 border-t border-subtle text-xs text-sub">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg surface-card tabular-nums">
            <TrendingDown className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Economizado:</span>
            <strong className="text-main">{formatBytes(overview?.total_bytes_saved ?? 0)}</strong>
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg surface-card">
            <HardDrive className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
            <strong className="text-main">
              {overview?.runtime_mode === "portable_usb"
                ? `Pendrive (${overview.drive_letter})`
                : overview?.runtime_mode === "installed_local"
                ? "Instalado no PC"
                : `Portátil (${overview?.drive_letter ?? "Local"})`}
            </strong>
          </div>
          {overview && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg surface-card tabular-nums">
              <Cpu className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
              <span>
                {overview.cpu_cores} núcleos • {Math.round(overview.total_memory_mb / 1024)} GB RAM
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Smart Global Dropzone (Permute-style auto-detection) */}
      <SmartGlobalDropzone
        onHandoffToTool={onHandoffToTool}
        onJobDone={onRefresh}
      />

      {/* Discreet Recent Tools Strip */}
      {recentTools.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
            <Clock className="w-3.5 h-3.5" />
            Ferramentas recentes
          </div>
          <div className="flex flex-wrap gap-2">
            {recentTools.map((tool) => {
              const cat = TOOL_CATEGORY_META[tool.category];
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => onNavigate(tool.section, tool.subTab, tool.id)}
                  className="surface-card hover:border-sky-400 inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium text-main transition cursor-pointer"
                >
                  <span
                    className={`w-5 h-5 rounded-md flex items-center justify-center [&>svg]:w-3 [&>svg]:h-3 ${cat.tileClass}`}
                  >
                    {tool.icon}
                  </span>
                  {tool.title}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Category Pills + Vertical Card Gallery */}
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", "Principais"],
                ["pdf", "PDF"],
                ["files", "Arquivos e Imagens"],
                ["media", "Mídia e Dados"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`px-3.5 py-1.5 rounded-full text-xs cursor-pointer ${
                  filter === id ? "tab-btn-active" : "tab-btn"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onNavigate("pdf")}
            className="text-xs font-medium text-sub hover:text-main inline-flex items-center gap-1 cursor-pointer"
          >
            Ver todas as ferramentas
            <ArrowRight className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {visibleTools.map((tool) => {
            const cat = TOOL_CATEGORY_META[tool.category];
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onNavigate(tool.section, tool.subTab, tool.id)}
                className="tool-tile rounded-2xl p-5 text-left flex flex-col justify-between gap-3.5 cursor-pointer group"
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 group-hover:scale-105 transition ${cat.tileClass}`}
                  >
                    {tool.icon}
                  </div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted px-2 py-0.5 rounded-md surface-subtle">
                    {cat.shortLabel}
                  </span>
                </div>
                <div>
                  <div className="text-[14px] font-semibold text-main leading-snug">
                    {tool.title}
                  </div>
                  <div className="text-xs text-sub mt-1 leading-relaxed line-clamp-2">
                    {tool.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Recent Activity */}
      <div className="surface-card rounded-2xl p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[13px] font-semibold text-main">Atividade recente</h2>
          {history.length > 0 && (
            <button
              type="button"
              onClick={handleClearHistory}
              className="inline-flex items-center gap-1 text-xs text-muted hover:text-red-600 transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Limpar
            </button>
          )}
        </div>

        {loading ? (
          <div className="space-y-2 py-1" aria-busy="true">
            <div className="h-11 rounded-xl skeleton-shimmer" />
            <div className="h-11 rounded-xl skeleton-shimmer" />
          </div>
        ) : history.length === 0 ? (
          <div className="text-center py-5 text-xs text-muted">
            Nenhuma operação realizada ainda. Arraste arquivos acima ou pressione Ctrl+K para começar.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
            {history.slice(0, 10).map((job) => (
              <div
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl surface-subtle"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-main">{job.title}</div>
                  <div className="text-[11px] text-muted flex flex-wrap items-center gap-2 mt-0.5 tabular-nums">
                    <span>
                      {formatBytes(job.input_bytes)} → {formatBytes(job.output_bytes)}
                    </span>
                    {job.saved_bytes > 0 && (
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                        -{job.saved_percent.toFixed(1)}%
                      </span>
                    )}
                    <span>• {formatDuration(job.duration_ms)}</span>
                  </div>
                </div>
                {job.output_files[0] && (
                  <button
                    type="button"
                    onClick={() => api.revealInExplorer(job.output_files[0])}
                    className="btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                    Abrir
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
