import React, { useState } from "react";
import {
  CheckCircle2,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  MousePointerClick,
  RefreshCw,
  Trash2,
  Usb,
  XCircle,
} from "lucide-react";
import type { InstallOptions, InstallReport, SystemOverview } from "@/types/pandora";
import { api, extractErrorMessage, formatBytes } from "@/services/tauriApi";

interface PortableCenterViewProps {
  overview: SystemOverview | null;
  onRefresh: () => void;
}

export const PortableCenterView: React.FC<PortableCenterViewProps> = ({
  overview,
  onRefresh,
}) => {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<InstallReport | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [installOpts, setInstallOpts] = useState<InstallOptions>({
    create_desktop_shortcut: true,
    create_start_menu_shortcut: true,
    register_context_menu: true,
    copy_engines: true,
    copy_modules: true,
    copy_user_data: true,
  });

  const handleInstallPc = async () => {
    setBusy(true);
    setError(null);
    setReport(null);
    setMessage(null);
    try {
      setReport(await api.installToPc(installOpts));
      onRefresh();
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleExportUsb = async (letter: string) => {
    setBusy(true);
    setError(null);
    setReport(null);
    setMessage(null);
    try {
      setReport(await api.exportToUsb(letter));
      onRefresh();
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleContextMenu = async () => {
    if (!overview) return;
    setBusy(true);
    setError(null);
    try {
      const active = await api.toggleContextMenu(!overview.context_menu_installed);
      setMessage(active ? "Menu de contexto ativado." : "Menu de contexto removido.");
      onRefresh();
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleUninstall = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setMessage(await api.uninstallFromPc());
      onRefresh();
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <Usb className="w-5 h-5 text-[var(--accent-icon)]" />
          <h1 className="text-lg font-semibold text-main">Pendrive e Instalação no PC</h1>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Atualizar
        </button>
      </div>

      {error && <div className="banner-danger p-3.5 rounded-xl text-xs">{error}</div>}
      {message && <div className="banner-success p-3.5 rounded-xl text-xs">{message}</div>}
      {report && (
        <div className="banner-success p-4 rounded-xl text-xs space-y-1.5">
          <div className="font-semibold flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" />
            {report.message}
          </div>
          <div className="opacity-90 tabular-nums">
            {report.copied_files} arquivo(s) • {formatBytes(report.copied_bytes)} • {report.target_dir}
          </div>
          <button
            type="button"
            onClick={() => api.revealInExplorer(report.target_dir)}
            className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1 rounded-md mt-1 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
            Abrir pasta
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="surface-card rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[13px] font-semibold text-main flex items-center gap-2">
                <Download className="w-4 h-4 text-[var(--accent-icon)]" />
                Instalar neste computador
              </h2>
              <p className="text-[11px] text-muted mt-0.5 truncate">
                {overview?.installed_pc_path}
              </p>
            </div>
            {overview?.installed_on_pc && (
              <span className="banner-success px-2 py-0.5 rounded text-[11px] font-semibold">
                v{overview.installed_pc_version ?? "1.0"}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-sub">
            {(
              [
                ["create_desktop_shortcut", "Atalho na Área de Trabalho"],
                ["create_start_menu_shortcut", "Atalho no Menu Iniciar"],
                ["register_context_menu", "Menu do botão direito"],
                ["copy_engines", "Copiar motores (FFmpeg/QPDF)"],
                ["copy_modules", "Copiar módulos opcionais"],
                ["copy_user_data", "Copiar configurações"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={installOpts[key]}
                  onChange={(e) => setInstallOpts({ ...installOpts, [key]: e.target.checked })}
                  className="accent-orange-500"
                />
                {label}
              </label>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-subtle">
            <button
              type="button"
              disabled={busy}
              onClick={handleInstallPc}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              {overview?.installed_on_pc ? "Atualizar no PC" : "Instalar no PC"}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={handleToggleContextMenu}
              className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs cursor-pointer"
            >
              <MousePointerClick className="w-3.5 h-3.5" />
              {overview?.context_menu_installed ? "Desativar botão direito" : "Ativar botão direito"}
            </button>

            {overview?.installed_on_pc && (
              <button
                type="button"
                disabled={busy}
                onClick={handleUninstall}
                className="banner-danger inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Desinstalar
              </button>
            )}
          </div>
        </div>

        <div className="surface-card rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-[13px] font-semibold text-main flex items-center gap-2">
              <Usb className="w-4 h-4 text-[var(--accent-icon)]" />
              Copiar para Pendrive USB
            </h2>
            <p className="text-[11px] text-muted mt-0.5">
              Gera cópia portátil com execução independente
            </p>
          </div>

          {overview && overview.removable_drives.length > 0 ? (
            <div className="space-y-2">
              {overview.removable_drives.map((d) => (
                <div
                  key={d.letter}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg surface-subtle"
                >
                  <div className="flex items-center gap-2.5">
                    <HardDrive className="w-4 h-4 text-[var(--accent-icon)]" />
                    <div className="text-xs">
                      <div className="font-semibold text-main">
                        {d.letter} — {d.label}
                      </div>
                      <div className="text-[11px] text-muted tabular-nums">
                        {d.free_gb} GB livres / {d.total_gb} GB
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleExportUsb(d.letter)}
                    className="btn-primary px-3 py-1.5 rounded-lg text-xs cursor-pointer"
                  >
                    {d.has_pandora ? "Atualizar" : "Copiar"}
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg p-5 surface-subtle border border-dashed text-center text-xs text-muted">
              Nenhum pendrive detectado. Conecte um pendrive e clique em Atualizar.
            </div>
          )}

          <div className="text-[11px] text-muted truncate">
            Diretório atual: <code className="selectable">{overview?.base_dir}</code>
          </div>
        </div>
      </div>

      <div className="surface-card rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold text-main">Componentes e Motores</h2>
          {overview && (
            <button
              type="button"
              onClick={() => api.revealInExplorer(overview.base_dir)}
              className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
              Abrir pasta
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {[...(overview?.engines ?? []), ...(overview?.optional_modules ?? [])].map((eng) => (
            <div
              key={eng.id}
              className="p-3 rounded-lg surface-subtle flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-main flex items-center gap-1.5">
                  {eng.available ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-muted shrink-0" />
                  )}
                  <span className="truncate">{eng.name}</span>
                </div>
                {eng.version && (
                  <div className="text-[11px] text-muted mt-0.5 truncate">{eng.version}</div>
                )}
              </div>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                  eng.available ? "banner-success" : "surface-card text-muted"
                }`}
              >
                {eng.available ? "Ativo" : "Opcional"}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
