import React, { useCallback, useEffect, useState } from "react";
import {
  Archive,
  FileText,
  Film,
  Image as ImageIcon,
  LayoutDashboard,
  Moon,
  Search,
  Sun,
  Usb,
  Wand2,
  Wrench,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry, NavSection, SystemOverview } from "@/types/pandora";
import { api } from "@/services/tauriApi";
import { ToastProvider } from "@/context/ToastContext";
import { useRecentTools } from "@/hooks/useRecentTools";
import type { ToolDefinition } from "@/registry/toolRegistry";
import { CommandPalette } from "@/components/CommandPalette";
import { SavingsWidget } from "@/components/SavingsWidget";
import { DashboardView } from "@/modules/DashboardView";
import { PdfStudioView } from "@/modules/PdfStudioView";
import { ArchiveView } from "@/modules/ArchiveView";
import { ImageStudioView } from "@/modules/ImageStudioView";
import { MediaStudioView } from "@/modules/MediaStudioView";
import { ToolsDataView } from "@/modules/ToolsDataView";
import { RecipesView } from "@/modules/RecipesView";
import { PortableCenterView } from "@/modules/PortableCenterView";

const AppShell: React.FC = () => {
  const [section, setSection] = useState<NavSection>("dashboard");
  const [subTab, setSubTab] = useState<string | undefined>(undefined);
  const [navNonce, setNavNonce] = useState(0);
  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [history, setHistory] = useState<JobTelemetry[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  // Light mode is default; dark mode is optional
  const [darkMode, setDarkMode] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [handoffFiles, setHandoffFiles] = useState<FileEntryInfo[]>([]);

  const { recentIds, recordToolUse } = useRecentTools();

  const refreshData = useCallback(async () => {
    try {
      const [ov, hist] = await Promise.all([api.getSystemOverview(), api.getHistory()]);
      setOverview(ov);
      setHistory(hist);
    } catch {
      // Ignore outside Tauri
    } finally {
      setLoadingInitial(false);
    }
  }, []);

  useEffect(() => {
    refreshData();
    api
      .getConfig()
      .then((cfg) => {
        if (cfg.theme === "dark") setDarkMode(true);
      })
      .catch(() => {});
  }, [refreshData]);

  // Global Ctrl+K / Cmd+K Command Palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!overview?.launch_args?.length) return;
    const args = overview.launch_args;
    if (args.includes("--theme=dark")) setDarkMode(true);
    if (args.includes("--theme=light")) setDarkMode(false);
    if (args.includes("--palette")) setPaletteOpen(true);

    if (args.includes("--action=pdf")) setSection("pdf");
    else if (args.includes("--action=compress")) {
      setSection("pdf");
      setSubTab("compress");
    } else if (args.includes("--action=archive")) setSection("archive");
    else if (args.includes("--action=scrub")) {
      setSection("tools");
      setSubTab("privacy");
    }
  }, [overview?.launch_args]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    document.documentElement.classList.toggle("light", !darkMode);
  }, [darkMode]);

  const toggleTheme = async () => {
    const next = !darkMode;
    setDarkMode(next);
    try {
      const cfg = await api.getConfig();
      await api.saveConfig({ ...cfg, theme: next ? "dark" : "light" });
    } catch {
      // Ignore outside Tauri
    }
  };

  const navigate = useCallback(
    (next: NavSection, tab?: string, toolIdToRecord?: string) => {
      setSection(next);
      setSubTab(tab);
      setNavNonce((n) => n + 1);
      if (toolIdToRecord) recordToolUse(toolIdToRecord);
    },
    [recordToolUse]
  );

  const handleSelectPaletteTool = useCallback(
    (tool: ToolDefinition) => {
      setPaletteOpen(false);
      navigate(tool.section, tool.subTab, tool.id);
    },
    [navigate]
  );

  const handleSmartHandoff = useCallback(
    (nextSection: NavSection, nextTab: string | undefined, dropped: FileEntryInfo[]) => {
      setHandoffFiles(dropped);
      navigate(nextSection, nextTab, nextTab || nextSection);
    },
    [navigate]
  );

  const consumeHandoff = useCallback(() => {
    setHandoffFiles([]);
  }, []);

  const navItems: Array<{ id: NavSection; label: string; icon: React.ReactNode }> = [
    { id: "dashboard", label: "Início", icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: "pdf", label: "PDF", icon: <FileText className="w-4 h-4" /> },
    { id: "archive", label: "Compactar", icon: <Archive className="w-4 h-4" /> },
    { id: "images", label: "Imagens", icon: <ImageIcon className="w-4 h-4" /> },
    { id: "media", label: "Vídeo e Áudio", icon: <Film className="w-4 h-4" /> },
    { id: "tools", label: "Utilitários", icon: <Wrench className="w-4 h-4" /> },
    { id: "recipes", label: "Automações", icon: <Wand2 className="w-4 h-4" /> },
    { id: "portable", label: "Pendrive e PC", icon: <Usb className="w-4 h-4" /> },
  ];

  return (
    <div className="h-screen w-screen flex overflow-hidden surface-app">
      {/* Sidebar */}
      <aside className="w-56 shrink-0 flex flex-col justify-between border-r surface-sidebar p-3.5">
        <div className="space-y-3.5">
          {/* Brand */}
          <div className="flex items-center gap-2.5 px-1.5 pt-0.5">
            <img
              src={darkMode ? "/pandora-logo-dark.svg" : "/pandora-logo.svg"}
              alt="Pandora"
              className="w-9 h-9 rounded-xl shadow-sm shrink-0"
            />
            <div className="min-w-0">
              <div className="text-[15px] font-bold tracking-tight text-main leading-none">
                Pandora
              </div>
              <div className="text-[11px] text-muted mt-0.5">
                v{overview?.app_version ?? "2.0.0"}
              </div>
            </div>
          </div>

          {/* Quick Command Palette Trigger (Ctrl+K) */}
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg surface-subtle hover:border-[var(--border-strong)] text-left transition cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 text-xs text-muted">
              <Search className="w-3.5 h-3.5" />
              Busca rápida...
            </span>
            <kbd className="px-1.5 py-0.5 rounded surface-card border border-subtle text-[10px] font-mono text-muted">
              Ctrl K
            </kbd>
          </button>

          {/* Runtime status */}
          <button
            type="button"
            onClick={() => navigate("portable")}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg pill-accent text-left transition cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <span className="text-xs font-medium truncate">
                {overview?.runtime_mode === "portable_usb"
                  ? `Pendrive (${overview.drive_letter})`
                  : overview?.runtime_mode === "installed_local"
                  ? "Instalado no PC"
                  : "Modo Portátil"}
              </span>
            </div>
            <Usb className="w-3.5 h-3.5 shrink-0 opacity-80" />
          </button>

          {/* Navigation */}
          <nav className="space-y-0.5">
            {navItems.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] transition cursor-pointer ${
                    active
                      ? "pandora-gradient text-white font-semibold shadow-sm"
                      : "text-sub hover:bg-[var(--bg-hover)] hover:text-main font-medium"
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Footer */}
        <div className="space-y-2 pt-3 border-t border-subtle">
          <SavingsWidget
            totalSavedBytes={overview?.total_bytes_saved ?? 0}
            history={history}
          />

          <button
            type="button"
            onClick={toggleTheme}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg btn-secondary text-xs cursor-pointer"
          >
            <span>{darkMode ? "Modo Claro" : "Modo Escuro"}</span>
            {darkMode ? (
              <Sun className="w-3.5 h-3.5 text-sky-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-sub" />
            )}
          </button>

          <div className="text-[10px] text-muted text-center pt-0.5">
            © 2026 Pandora • Todos os direitos reservados
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto px-7 py-6">
        <div className="max-w-6xl mx-auto">
          {section === "dashboard" && (
            <DashboardView
              overview={overview}
              history={history}
              loading={loadingInitial}
              recentIds={recentIds}
              onOpenPalette={() => setPaletteOpen(true)}
              onNavigate={navigate}
              onHandoffToTool={handleSmartHandoff}
              onRefresh={refreshData}
            />
          )}
          {section === "pdf" && (
            <PdfStudioView
              initialTab={subTab}
              navNonce={navNonce}
              initialFiles={handoffFiles}
              onConsumeInitialFiles={consumeHandoff}
              onRecordToolUse={recordToolUse}
              onJobDone={refreshData}
            />
          )}
          {section === "archive" && (
            <ArchiveView
              initialTab={subTab}
              initialFiles={handoffFiles}
              onConsumeInitialFiles={consumeHandoff}
              onJobDone={refreshData}
            />
          )}
          {section === "images" && (
            <ImageStudioView
              initialFiles={handoffFiles}
              onConsumeInitialFiles={consumeHandoff}
              onJobDone={refreshData}
            />
          )}
          {section === "media" && (
            <MediaStudioView
              overview={overview}
              initialFiles={handoffFiles}
              onConsumeInitialFiles={consumeHandoff}
              onJobDone={refreshData}
            />
          )}
          {section === "tools" && (
            <ToolsDataView
              initialTab={subTab}
              initialFiles={handoffFiles}
              onConsumeInitialFiles={consumeHandoff}
              onJobDone={refreshData}
            />
          )}
          {section === "recipes" && <RecipesView onJobDone={refreshData} />}
          {section === "portable" && (
            <PortableCenterView overview={overview} onRefresh={refreshData} />
          )}
        </div>
      </main>

      {/* Global Command Palette */}
      <CommandPalette
        open={paletteOpen}
        recentIds={recentIds}
        onClose={() => setPaletteOpen(false)}
        onSelectTool={handleSelectPaletteTool}
      />
    </div>
  );
};

export const App: React.FC = () => (
  <ToastProvider>
    <AppShell />
  </ToastProvider>
);

export default App;
