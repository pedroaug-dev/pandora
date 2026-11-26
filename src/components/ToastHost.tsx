import React from "react";
import { AlertCircle, CheckCircle2, FolderOpen, Info, TrendingDown, X } from "lucide-react";
import { useToasts } from "@/context/ToastContext";
import { api, formatDuration } from "@/services/tauriApi";

export const ToastHost: React.FC = () => {
  const { toasts, dismissToast } = useToasts();
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2.5 w-[350px] max-w-[calc(100vw-2rem)] pointer-events-none"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto surface-elevated rounded-xl p-3.5 shadow-xl border border-[var(--border-strong)] flex items-start gap-2.5 toast-enter"
        >
          {t.kind === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          ) : t.kind === "error" ? (
            <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 text-[var(--accent-icon)] shrink-0 mt-0.5" />
          )}

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="text-xs font-semibold text-main leading-snug">{t.title}</div>
            {(t.subtitle || t.savedPercent !== undefined || t.durationMs !== undefined) && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-sub tabular-nums">
                {t.subtitle && <span className="truncate max-w-[190px]">{t.subtitle}</span>}
                {t.savedPercent !== undefined && (
                  <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 font-semibold">
                    <TrendingDown className="w-3 h-3" />-{t.savedPercent.toFixed(1)}%
                  </span>
                )}
                {t.durationMs !== undefined && (
                  <span className="text-muted">• {formatDuration(t.durationMs)}</span>
                )}
              </div>
            )}
            {t.outputPath && (
              <button
                type="button"
                onClick={() => api.revealInExplorer(t.outputPath!)}
                className="btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
              >
                <FolderOpen className="w-3 h-3 text-[var(--accent-icon)]" />
                Abrir pasta do arquivo
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="p-1 rounded text-muted hover:text-main cursor-pointer shrink-0"
            aria-label="Fechar notificação"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
