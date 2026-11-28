import React, { useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Plus,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import type { FileEntryInfo } from "@/types/pandora";
import { api, formatBytes, pickFiles } from "@/services/tauriApi";
import { UniversalFilePreview } from "@/components/UniversalFilePreview";

interface DropZoneCardProps {
  title: string;
  subtitle?: string;
  files: FileEntryInfo[];
  onChange: (files: FileEntryInfo[]) => void;
  multiple?: boolean;
  allowFolders?: boolean;
  filters?: Array<{ name: string; extensions: string[] }>;
  reorderable?: boolean;
  /** Automatically renders a live preview right after upload (enabled by default for all tools). */
  showPreview?: boolean;
  /** Optional primary action(s) rendered right beside "Adicionar mais" in the header so users never have to scroll past previews. */
  headerActions?: React.ReactNode;
  /** Optional controlled active file index (allows clicking rows inside the list to switch active file even when showPreview=false). */
  activeIndex?: number;
  /** Optional callback invoked when the user clicks a file row in the list. */
  onSelectFile?: (index: number) => void;
  /** Optional module controls/options rendered above the file preview so the preview always stays last. */
  children?: React.ReactNode;
}

export const DropZoneCard: React.FC<DropZoneCardProps> = ({
  title,
  subtitle,
  files,
  onChange,
  multiple = true,
  allowFolders = false,
  filters,
  reorderable = false,
  showPreview = true,
  headerActions,
  activeIndex,
  onSelectFile,
  children,
}) => {
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [previewIdx, setPreviewIdx] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(true);

  useEffect(() => {
    if (previewIdx >= files.length && files.length > 0) {
      setPreviewIdx(0);
    }
  }, [files.length, previewIdx]);

  const acceptDroppedPaths = async (rawPaths: string[]) => {
    if (!rawPaths.length) return;
    setDialogError(null);
    try {
      const allowedExts = filters
        ? new Set(filters.flatMap((f) => f.extensions.map((e) => e.toLowerCase())))
        : null;
      const inspected = await api.inspectFiles(rawPaths);
      const valid = inspected.filter((item) => {
        if (item.is_dir) return allowFolders;
        if (!allowedExts || allowedExts.size === 0) return true;
        return allowedExts.has(item.extension.toLowerCase());
      });
      if (valid.length === 0) {
        if (allowedExts && allowedExts.size > 0) {
          setDialogError(
            `Formato não aceito nesta ferramenta (${Array.from(allowedExts)
              .map((e) => `.${e}`)
              .join(", ")}).`
          );
        }
        return;
      }
      if (!multiple) {
        onChange(valid.slice(0, 1));
        return;
      }
      const existing = new Set(files.map((f) => f.path));
      onChange([...files, ...valid.filter((i) => !existing.has(i.path))]);
    } catch (e) {
      setDialogError(String(e));
    }
  };

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    try {
      getCurrentWebview()
        .onDragDropEvent((event) => {
          if (event.payload.type === "over" || event.payload.type === "enter") {
            setDragging(true);
          } else if (event.payload.type === "leave") {
            setDragging(false);
          } else if (event.payload.type === "drop") {
            setDragging(false);
            acceptDroppedPaths(event.payload.paths);
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // Ignore outside Tauri runtime
    }
    return () => {
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, multiple, allowFolders]);

  const handleAddFiles = async () => {
    setDialogError(null);
    try {
      const picked = await pickFiles({ multiple, filters, title });
      if (picked.length === 0) return;
      const inspected = await api.inspectFiles(picked);
      if (!multiple) {
        onChange(inspected.slice(0, 1));
        return;
      }
      const existing = new Set(files.map((f) => f.path));
      onChange([...files, ...inspected.filter((i) => !existing.has(i.path))]);
    } catch (e) {
      setDialogError(String(e));
    }
  };

  const handleAddFolder = async () => {
    setDialogError(null);
    try {
      const picked = await pickFiles({
        multiple: true,
        directory: true,
        title: "Selecionar pasta",
      });
      if (picked.length === 0) return;
      const inspected = await api.inspectFiles(picked);
      const existing = new Set(files.map((f) => f.path));
      onChange([...files, ...inspected.filter((i) => !existing.has(i.path))]);
    } catch (e) {
      setDialogError(String(e));
    }
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= files.length) return;
    const copy = [...files];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    onChange(copy);
  };

  const removeItem = (idx: number) => {
    onChange(files.filter((_, i) => i !== idx));
  };

  const totalSize = files.reduce((acc, f) => acc + f.size_bytes, 0);

  // Empty state: Inviting iLovePDF-inspired center drop stage with Sun Fox CTA
  if (files.length === 0) {
    return (
      <div className="space-y-4">
        <div className="space-y-2.5">
          {dialogError && (
            <div className="px-3.5 py-2 rounded-xl banner-danger text-xs">{dialogError}</div>
          )}
          <div
            className={`drop-stage rounded-2xl px-6 py-9 flex flex-col items-center justify-center text-center gap-3.5 ${
              dragging ? "drop-stage-active" : ""
            }`}
          >
            <div className="w-12 h-12 rounded-2xl pill-accent flex items-center justify-center">
              <UploadCloud className="w-6 h-6 text-[var(--accent-icon)]" />
            </div>
            <div className="space-y-0.5 max-w-md">
              <h3 className="text-[15px] font-semibold text-main">{title}</h3>
              {subtitle && <p className="text-xs text-sub">{subtitle}</p>}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleAddFiles}
                className="btn-primary inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-[13px] cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {multiple ? "Selecionar arquivos" : "Selecionar arquivo"}
              </button>
              {allowFolders && (
                <button
                  type="button"
                  onClick={handleAddFolder}
                  className="btn-secondary inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-[13px] cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4 text-[var(--accent-icon)]" />
                  Selecionar pasta
                </button>
              )}
            </div>
            <span className="text-[11px] text-muted">
              {dragging
                ? "Solte os arquivos aqui para adicionar"
                : "ou arraste e solte os arquivos diretamente nesta área"}
            </span>
          </div>
        </div>
        {children}
      </div>
    );
  }

  // Populated file list: File queue -> Module controls (children) -> Preview LAST
  const previewTarget =
    showPreview && previewOpen
      ? files[previewIdx] && !files[previewIdx].is_dir
        ? files[previewIdx]
        : files.find((f) => !f.is_dir) ?? null
      : null;

  return (
    <div className="space-y-4">
      <div
        className={`surface-card rounded-2xl p-4 space-y-3 transition ${
          dragging ? "ring-2 ring-orange-400" : ""
        }`}
      >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold text-main">{title}</h3>
          {subtitle && <p className="text-xs text-muted mt-0.5">{subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleAddFiles}
            className={`${
              headerActions ? "btn-secondary" : "btn-primary"
            } inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer`}
          >
            <Plus className={`w-3.5 h-3.5 ${headerActions ? "text-[var(--accent-icon)]" : ""}`} />
            {multiple ? "Adicionar mais" : "Trocar arquivo"}
          </button>
          {headerActions}
          {allowFolders && (
            <button
              type="button"
              onClick={handleAddFolder}
              className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Pasta
            </button>
          )}
          <button
            type="button"
            onClick={() => onChange([])}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-muted hover:text-red-600 transition cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Limpar
          </button>
        </div>
      </div>

      {dialogError && (
        <div className="px-3 py-2 rounded-lg banner-danger text-xs">{dialogError}</div>
      )}

      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
        {files.map((f, idx) => {
          const selectable = !f.is_dir && (Boolean(onSelectFile) || showPreview);
          const isPreviewing = onSelectFile
            ? !f.is_dir && idx === (activeIndex ?? 0)
            : showPreview && !f.is_dir && idx === previewIdx;
          return (
            <div
              key={f.path}
              onClick={() => {
                if (f.is_dir) return;
                if (onSelectFile) {
                  onSelectFile(idx);
                }
                if (showPreview) {
                  setPreviewIdx(idx);
                  setPreviewOpen(true);
                }
              }}
              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl transition ${
                isPreviewing
                  ? "option-card-active"
                  : "surface-subtle"
              } ${selectable ? "cursor-pointer" : ""}`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg pill-accent flex items-center justify-center shrink-0">
                  {f.is_dir ? (
                    <FolderOpen className="w-4 h-4" />
                  ) : (
                    <FileText className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-main truncate flex items-center gap-1.5">
                    <span className="truncate">{f.name}</span>
                    {isPreviewing && files.length > 1 && (
                      <span className="pill-accent px-1.5 py-0.2 rounded text-[9px] font-semibold shrink-0">
                        Visualizando
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-muted truncate tabular-nums">
                    {f.is_dir ? "Pasta" : formatBytes(f.size_bytes)} • {f.path}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {reorderable && (
                  <>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        moveItem(idx, -1);
                      }}
                      disabled={idx === 0}
                      className="p-1 rounded text-sub hover:text-main disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        moveItem(idx, 1);
                      }}
                      disabled={idx === files.length - 1}
                      className="p-1 rounded text-sub hover:text-main disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeItem(idx);
                  }}
                  className="p-1 rounded text-muted hover:text-red-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
        <div className="flex items-center justify-between pt-1.5 text-[11px] text-muted tabular-nums">
          <span>{files.length} item(ns) na fila</span>
          <div className="flex items-center gap-3">
            {showPreview && files.some((f) => !f.is_dir) && (
              <button
                type="button"
                onClick={() => setPreviewOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[var(--accent-text)] font-medium hover:underline cursor-pointer"
              >
                {previewOpen ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                {previewOpen ? "Ocultar prévia" : "Visualizar arquivo"}
              </button>
            )}
            <span>Total: {formatBytes(totalSize)}</span>
          </div>
        </div>
      </div>
      </div>

      {children}

      {previewTarget && (
        <div className="surface-card rounded-2xl p-3">
          <UniversalFilePreview
            key={previewTarget.path}
            filePath={previewTarget.path}
            fileName={previewTarget.name}
            sizeBytes={previewTarget.size_bytes}
            badge="Prévia do arquivo enviado"
            compactHeightClass="h-[78vh] min-h-[720px] max-h-[960px]"
          />
        </div>
      )}
    </div>
  );
};
