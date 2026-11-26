import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Scissors,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { FileEntryInfo, PdfInspectResult } from "@/types/pandora";
import {
  api,
  extractErrorMessage,
  formatBytes,
  pickFiles,
  pickSaveFile,
} from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { BatchProgressBar } from "@/components/SkeletonLoader";
import { AdobePdfScrollViewer } from "@/components/AdobePdfScrollViewer";

interface VisualSplitPdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

interface OutputPartMeta {
  path: string;
  name: string;
  sizeBytes: number;
  pageCount: number | null;
}

function computePreviewCuts(
  mode: "max_mb" | "ranges" | "every_n",
  totalPages: number,
  ranges: string,
  everyN: string
): Set<number> {
  const cuts = new Set<number>();
  if (totalPages <= 1) return cuts;

  if (mode === "every_n") {
    const step = Math.max(1, parseInt(everyN, 10) || 1);
    for (let p = step; p < totalPages; p += step) cuts.add(p);
  } else if (mode === "ranges") {
    for (const group of ranges.split(";")) {
      const tokens = group
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const last = tokens[tokens.length - 1];
      if (!last) continue;
      const endNum = last.includes("-")
        ? parseInt(last.split("-")[1]?.trim() || "", 10)
        : parseInt(last, 10);
      if (!Number.isNaN(endNum) && endNum >= 1 && endNum < totalPages) {
        cuts.add(endNum);
      }
    }
  }
  return cuts;
}

/**
 * Minimalist, high-clarity Adobe-style Split PDF Workspace:
 * - Zero redundant stacked cards: once uploaded, collapses into a sleek 1-line file strip
 * - Single unified top bar: [← Antes | Depois (N) →] + contextual Download / Edit controls
 * - Tall full-page 100%-zoom Adobe scrollable PDF viewer front and center
 * - Edit & Confirm available seamlessly in BOTH "Antes" and "Depois" (collapsible drawer in "Depois")
 */
export const VisualSplitPdfWorkspace: React.FC<VisualSplitPdfWorkspaceProps> = ({
  files,
  onChangeFiles,
  onJobDone,
}) => {
  const { pushJobToast, pushToast } = useToasts();

  const [splitMode, setSplitMode] = useState<"max_mb" | "ranges" | "every_n">("max_mb");
  const [splitMaxMb, setSplitMaxMb] = useState("3");
  const [splitRanges, setSplitRanges] = useState("1-3; 4-6");
  const [splitEveryN, setSplitEveryN] = useState("1");
  const [splitInfo, setSplitInfo] = useState<PdfInspectResult | null>(null);

  const [stage, setStage] = useState<"before" | "after">("before");
  const [showEditInAfter, setShowEditInAfter] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parts, setParts] = useState<OutputPartMeta[]>([]);
  const [selectedPartIdx, setSelectedPartIdx] = useState(0);
  const [splitVersion, setSplitVersion] = useState(0);

  const activeFile = files[0] ?? null;

  useEffect(() => {
    if (!activeFile) {
      setSplitInfo(null);
      setParts([]);
      setStage("before");
      setShowEditInAfter(false);
      return;
    }
    setStage("before");
    setShowEditInAfter(false);
    setParts([]);
    setError(null);
    api
      .pdfInspect(activeFile.path)
      .then(setSplitInfo)
      .catch(() => setSplitInfo(null));
  }, [activeFile?.path]);

  const previewCuts = useMemo(
    () => computePreviewCuts(splitMode, splitInfo?.page_count ?? 0, splitRanges, splitEveryN),
    [splitMode, splitInfo?.page_count, splitRanges, splitEveryN]
  );

  const handleReplaceFile = async () => {
    const picked = await pickFiles({
      multiple: false,
      title: "Trocar PDF para dividir",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!picked[0]) return;
    const inspected = await api.inspectFiles(picked);
    if (inspected[0]) onChangeFiles([inspected[0]]);
  };

  const handleConfirmSplit = async () => {
    if (!activeFile) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.pdfSplit({
        inputPath: activeFile.path,
        mode: splitMode,
        ranges: splitMode === "ranges" ? splitRanges : null,
        everyN: splitMode === "every_n" ? parseInt(splitEveryN, 10) || 1 : null,
        maxMb:
          splitMode === "max_mb"
            ? parseFloat(splitMaxMb.replace(",", ".")) || 3.0
            : null,
        outputDir: null,
      });

      const fileEntries = await api.inspectFiles(res.output_files);
      const enriched: OutputPartMeta[] = await Promise.all(
        fileEntries.map(async (entry) => {
          try {
            const info = await api.pdfInspect(entry.path);
            return {
              path: entry.path,
              name: entry.name,
              sizeBytes: entry.size_bytes,
              pageCount: info.page_count,
            };
          } catch {
            return {
              path: entry.path,
              name: entry.name,
              sizeBytes: entry.size_bytes,
              pageCount: null,
            };
          }
        })
      );

      setParts(enriched);
      setSelectedPartIdx(0);
      setSplitVersion((v) => v + 1);
      setStage("after");
      setShowEditInAfter(false);
      pushJobToast(res);
      onJobDone();
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro ao dividir PDF", subtitle: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadPart = async (part: OutputPartMeta) => {
    try {
      const dest = await pickSaveFile({
        title: `Baixar ${part.name}`,
        defaultPath: part.name,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!dest) return;
      await api.copyFileTo(part.path, dest);
      pushToast({
        kind: "success",
        title: "Parte salva com sucesso",
        subtitle: dest.split(/[\\/]/).pop(),
        outputPath: dest,
      });
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  const handleDownloadAllParts = async () => {
    if (parts.length === 0) return;
    try {
      const dirs = await pickFiles({
        directory: true,
        multiple: false,
        title: "Escolher pasta para baixar todas as partes",
      });
      if (!dirs[0]) return;
      const targetDir = dirs[0].replace(/\\+$/, "");
      for (const p of parts) {
        await api.copyFileTo(p.path, `${targetDir}\\${p.name}`);
      }
      pushToast({
        kind: "success",
        title: `${parts.length} parte(s) baixada(s)`,
        subtitle: targetDir,
        outputPath: targetDir,
      });
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  const hasAfter = parts.length > 0;
  const activePart = parts[selectedPartIdx] ?? parts[0] ?? null;

  const renderInlineConfigBar = () => (
    <div className="surface-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
      {/* Compact segmented mode pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ["max_mb", "Tamanho (MB)"],
            ["ranges", "Intervalos"],
            ["every_n", "A cada N págs."],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSplitMode(id)}
            className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer transition ${
              splitMode === id ? "tab-btn-active" : "tab-btn"
            }`}
          >
            {label}
          </button>
        ))}

        <div className="h-5 w-px bg-[var(--border-subtle)] mx-1 hidden sm:block" />

        {splitMode === "max_mb" && (
          <div className="flex items-center gap-1.5 text-xs">
            <input
              type="text"
              inputMode="decimal"
              value={splitMaxMb}
              onChange={(e) => setSplitMaxMb(e.target.value)}
              className="field-input w-16 px-2 py-1.5 text-center tabular-nums"
              title="Limite máximo em MB por arquivo"
            />
            <span className="text-muted text-[11px]">MB</span>
            {[1.5, 3, 5, 10].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setSplitMaxMb(String(v))}
                className="btn-secondary px-2 py-1 rounded-md text-[11px] cursor-pointer hidden md:inline-flex"
              >
                {v}
              </button>
            ))}
          </div>
        )}

        {splitMode === "ranges" && (
          <input
            type="text"
            value={splitRanges}
            onChange={(e) => setSplitRanges(e.target.value)}
            className="field-input w-48 px-2.5 py-1.5 text-xs"
            placeholder="Ex.: 1-3; 4-10"
          />
        )}

        {splitMode === "every_n" && (
          <div className="flex items-center gap-1.5 text-xs">
            <input
              type="number"
              min="1"
              value={splitEveryN}
              onChange={(e) => setSplitEveryN(e.target.value)}
              className="field-input w-16 px-2 py-1.5 text-center tabular-nums"
            />
            <span className="text-muted text-[11px]">pág./arquivo</span>
          </div>
        )}
      </div>

      <button
        type="button"
        disabled={busy || !activeFile}
        onClick={handleConfirmSplit}
        className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs cursor-pointer shrink-0"
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Scissors className="w-3.5 h-3.5" />}
        {hasAfter ? "Confirmar nova divisão" : "Dividir PDF"}
      </button>
    </div>
  );

  return (
    <div className="space-y-3">
      {busy && (
        <BatchProgressBar
          label="Dividindo PDF..."
          current={1}
          total={1}
          indeterminate
        />
      )}

      {/* Only show error banner (success uses clean non-intrusive toast + immediate "Depois" view!) */}
      {error && (
        <JobResultBanner
          job={null}
          error={error}
          showPreview={false}
          onDismiss={() => setError(null)}
        />
      )}

      {/* Empty state: inviting DropZoneCard */}
      {!activeFile ? (
        <DropZoneCard
          title="Selecionar PDF para dividir"
          subtitle="Visualize o documento completo antes e depois de dividir"
          files={files}
          onChange={onChangeFiles}
          multiple={false}
          showPreview={false}
          filters={[{ name: "PDF", extensions: ["pdf"] }]}
        />
      ) : (
        <>
          {/* Single Minimalist Unified Header: File Info + Antes/Depois Arrows + Actions */}
          <div className="surface-card rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
            {/* Compact File Info + Replace/Clear */}
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg pill-accent flex items-center justify-center shrink-0">
                <FileText className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-main truncate max-w-[220px]" title={activeFile.name}>
                  {activeFile.name}
                </div>
                <div className="text-[11px] text-muted tabular-nums">
                  {splitInfo ? `${splitInfo.page_count} págs. • ` : ""}
                  {formatBytes(activeFile.size_bytes)}
                </div>
              </div>
              <button
                type="button"
                onClick={handleReplaceFile}
                title="Trocar PDF"
                className="btn-secondary p-1.5 rounded-lg text-sub hover:text-main cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onChangeFiles([])}
                title="Remover PDF"
                className="btn-secondary p-1.5 rounded-lg text-muted hover:text-red-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Clean Before / After Segmented Arrow Switch */}
            <div className="inline-flex items-center p-1 rounded-xl surface-subtle gap-1">
              <button
                type="button"
                onClick={() => setStage("before")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                  stage === "before"
                    ? "sunfox-gradient text-white font-semibold"
                    : "text-sub hover:text-main font-medium"
                }`}
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                {stage === "after" ? "Ver Antes" : "Antes"}
              </button>
              <button
                type="button"
                disabled={!hasAfter}
                onClick={() => setStage("after")}
                title={
                  hasAfter
                    ? "Ver as partes geradas e baixar"
                    : "Clique em Dividir PDF para liberar o Depois"
                }
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition cursor-pointer disabled:opacity-40 ${
                  stage === "after"
                    ? "sunfox-gradient text-white font-semibold"
                    : "text-sub hover:text-main font-medium"
                }`}
              >
                Depois {hasAfter ? `(${parts.length})` : ""}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Contextual Download & Edit Buttons when in "Depois" */}
            {stage === "after" && hasAfter && (
              <div className="flex flex-wrap items-center gap-1.5">
                {activePart && (
                  <button
                    type="button"
                    onClick={() => handleDownloadPart(activePart)}
                    className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Baixar parte {selectedPartIdx + 1}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDownloadAllParts}
                  className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                  Baixar todas
                </button>
                {activePart && (
                  <button
                    type="button"
                    onClick={() => api.revealInExplorer(activePart.path)}
                    title="Abrir pasta no Windows Explorer"
                    className="btn-secondary p-1.5 rounded-xl cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowEditInAfter((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer ${
                    showEditInAfter ? "tab-btn-active" : "btn-secondary"
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Editar
                </button>
              </div>
            )}
          </div>

          {/* Inline Config Bar: Always visible in "Antes", collapsible on click in "Depois" */}
          {(stage === "before" || showEditInAfter) && renderInlineConfigBar()}

          {/* ==================== STAGE: ANTES (FULL-PAGE ADOBE VIEWER) ==================== */}
          {stage === "before" && (
            <AdobePdfScrollViewer
              pdfPath={activeFile.path}
              title={activeFile.name}
              badge="Antes — Original"
              cutAfterPages={previewCuts}
              maxHeightClass="h-[78vh] min-h-[720px] max-h-[960px]"
            />
          )}

          {/* ==================== STAGE: DEPOIS (CLEAN PARTS LIST + FULL-PAGE VIEWER) ==================== */}
          {stage === "after" && hasAfter && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-start">
              <div className="lg:col-span-3 surface-card rounded-2xl p-2.5 space-y-1.5 h-[78vh] min-h-[720px] max-h-[960px] overflow-y-auto">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted px-2 py-1">
                  {parts.length} parte(s)
                </div>
                {parts.map((part, idx) => {
                  const active = idx === selectedPartIdx;
                  return (
                    <div
                      key={part.path}
                      onClick={() => setSelectedPartIdx(idx)}
                      className={`rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer transition ${
                        active ? "option-card-active" : "surface-subtle hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-main">Parte {idx + 1}</div>
                        <div className="text-[10px] text-muted tabular-nums">
                          {part.pageCount ? `${part.pageCount} pág. • ` : ""}
                          {formatBytes(part.sizeBytes)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          handleDownloadPart(part);
                        }}
                        title={`Baixar Parte ${idx + 1}`}
                        className="btn-secondary p-1.5 rounded-lg shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="lg:col-span-9">
                {activePart && (
                  <AdobePdfScrollViewer
                    key={`${activePart.path}_${splitVersion}`}
                    pdfPath={activePart.path}
                    title={activePart.name}
                    badge={`Parte ${selectedPartIdx + 1} de ${parts.length}`}
                    maxHeightClass="h-[78vh] min-h-[720px] max-h-[960px]"
                  />
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
