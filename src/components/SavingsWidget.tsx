import React, { useMemo, useState } from "react";
import { ChevronUp, FileCheck2, TrendingDown } from "lucide-react";
import type { JobTelemetry } from "@/types/pandora";
import { formatBytes } from "@/services/tauriApi";

interface SavingsWidgetProps {
  totalSavedBytes: number;
  history: JobTelemetry[];
}

interface CategoryStat {
  key: string;
  label: string;
  bytes: number;
  jobs: number;
  colorClass: string;
}

export const SavingsWidget: React.FC<SavingsWidgetProps> = ({ totalSavedBytes, history }) => {
  const [open, setOpen] = useState(false);

  const stats = useMemo(() => {
    const buckets: Record<string, { label: string; bytes: number; jobs: number; colorClass: string }> = {
      pdf: { label: "PDFs", bytes: 0, jobs: 0, colorClass: "bg-orange-500" },
      image: { label: "Imagens", bytes: 0, jobs: 0, colorClass: "bg-amber-500" },
      archive: { label: "Compactação", bytes: 0, jobs: 0, colorClass: "bg-emerald-500" },
      media: { label: "Vídeos e Áudio", bytes: 0, jobs: 0, colorClass: "bg-violet-500" },
      other: { label: "Dados e Utilitários", bytes: 0, jobs: 0, colorClass: "bg-sky-500" },
    };

    let totalFiles = 0;
    for (const j of history) {
      totalFiles += Math.max(1, j.input_files.length);
      const cat = (j.category || "").toLowerCase();
      const target =
        cat === "pdf"
          ? buckets.pdf
          : cat === "image" || cat === "images"
          ? buckets.image
          : cat === "archive"
          ? buckets.archive
          : cat === "media"
          ? buckets.media
          : buckets.other;
      target.jobs += 1;
      if (j.saved_bytes > 0) target.bytes += j.saved_bytes;
    }

    const list: CategoryStat[] = Object.entries(buckets).map(([key, v]) => ({
      key,
      ...v,
    }));
    const computedSaved = list.reduce((a, b) => a + b.bytes, 0);
    const displayTotal = Math.max(totalSavedBytes, computedSaved);
    return { list, totalFiles, totalJobs: history.length, displayTotal };
  }, [history, totalSavedBytes]);

  return (
    <div
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      {open && (
        <div className="absolute bottom-full left-0 mb-2 w-64 surface-elevated rounded-xl p-3.5 shadow-2xl border border-[var(--border-strong)] z-40 space-y-3 toast-enter">
          <div className="flex items-center justify-between border-b border-subtle pb-2">
            <div>
              <div className="text-[11px] font-semibold text-main">Economia offline</div>
              <div className="text-[10px] text-muted tabular-nums">
                {stats.totalFiles} arquivo(s) em {stats.totalJobs} tarefa(s)
              </div>
            </div>
            <div className="w-7 h-7 rounded-lg pill-accent flex items-center justify-center">
              <FileCheck2 className="w-3.5 h-3.5" />
            </div>
          </div>

          <div className="space-y-2">
            {stats.list.map((cat) => {
              const pct =
                stats.displayTotal > 0
                  ? Math.round((cat.bytes / stats.displayTotal) * 100)
                  : 0;
              return (
                <div key={cat.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] tabular-nums">
                    <span className="text-sub">{cat.label}</span>
                    <span className="font-medium text-main">
                      {formatBytes(cat.bytes)}
                      {cat.jobs > 0 && (
                        <span className="text-muted font-normal ml-1">({cat.jobs})</span>
                      )}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full surface-subtle overflow-hidden">
                    <div
                      className={`h-full rounded-full ${cat.colorClass} transition-all duration-300`}
                      style={{ width: `${cat.bytes > 0 ? Math.max(6, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full text-left px-3 py-2 rounded-xl surface-subtle hover:border-[var(--accent-border)] transition cursor-pointer"
      >
        <div className="text-[11px] text-muted flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <TrendingDown className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            Economia total
          </span>
          <ChevronUp
            className={`w-3 h-3 text-muted transition-transform ${open ? "rotate-180" : ""}`}
          />
        </div>
        <div className="flex items-baseline justify-between mt-0.5 tabular-nums">
          <span className="text-sm font-semibold text-main">
            {formatBytes(stats.displayTotal)}
          </span>
          <span className="text-[10px] text-muted">{stats.totalFiles} arq.</span>
        </div>
      </button>
    </div>
  );
};
