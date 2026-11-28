import React, { useEffect, useMemo, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  ChevronLeft,
  ChevronRight,
  Grid2X2,
  Loader2,
  Maximize2,
  RotateCcw,
  RotateCw,
  Undo2,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry } from "@/types/pandora";
import { api, extractErrorMessage } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { SkeletonThumbGrid } from "@/components/SkeletonLoader";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface VisualRotatePdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

interface PageVisualState {
  pageNumber: number;
  /** Unbounded visual angle (e.g. -90, 90, 180, 270, 360) so CSS transition always rotates smoothly in the clicked direction! */
  visualDeg: number;
  thumbUrl: string;
}

type RotateScope = "all" | "even" | "odd" | "range";

interface BulkRotateOp {
  delta: number;
  scope: RotateScope;
  rangeExpr: string;
}

function resolveScopeSet(totalPages: number, scope: RotateScope, rangeExpr: string): Set<number> {
  if (scope === "all") {
    const out = new Set<number>();
    for (let p = 1; p <= totalPages; p++) out.add(p);
    return out;
  }
  if (scope === "even") {
    const out = new Set<number>();
    for (let p = 2; p <= totalPages; p += 2) out.add(p);
    return out;
  }
  if (scope === "odd") {
    const out = new Set<number>();
    for (let p = 1; p <= totalPages; p += 2) out.add(p);
    return out;
  }
  return parseRangeSet(rangeExpr, totalPages);
}

function applyBulkOpToList(list: PageVisualState[], op: BulkRotateOp): PageVisualState[] {
  const targets = resolveScopeSet(list.length, op.scope, op.rangeExpr);
  return list.map((item) =>
    targets.has(item.pageNumber) ? { ...item, visualDeg: item.visualDeg + op.delta } : item
  );
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function normDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function parseRangeSet(expr: string, maxPage: number): Set<number> {
  const out = new Set<number>();
  for (const part of expr.split(/[;,]/)) {
    const t = part.trim();
    if (!t) continue;
    if (t.includes("-")) {
      const [aStr, bStr] = t.split("-");
      const a = parseInt(aStr.trim(), 10);
      const b = parseInt(bStr.trim(), 10);
      if (!Number.isNaN(a) && !Number.isNaN(b) && a <= b) {
        for (let p = Math.max(1, a); p <= Math.min(maxPage, b); p++) out.add(p);
      }
    } else {
      const p = parseInt(t, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= maxPage) out.add(p);
    }
  }
  return out;
}

/**
 * Adobe Acrobat-style Visual PDF Rotator:
 * Live animated rotation of every page (individually or in bulk), Grid & Single-Page Focus views,
 * editable page jump, and lossless per-page rotation export.
 */
export const VisualRotatePdfWorkspace: React.FC<VisualRotatePdfWorkspaceProps> = ({
  files,
  onChangeFiles,
  onJobDone,
}) => {
  const { pushJobToast, pushToast } = useToasts();
  const [activeFileIdx, setActiveFileIdx] = useState(0);
  const [pagesByFile, setPagesByFile] = useState<Record<string, PageVisualState[]>>({});
  const pagesByFileRef = React.useRef<Record<string, PageVisualState[]>>({});
  pagesByFileRef.current = pagesByFile;
  /** Bulk rotations queued for PDFs in the batch whose thumbnails haven't been opened yet. */
  const [pendingOpsByFile, setPendingOpsByFile] = useState<Record<string, BulkRotateOp[]>>({});
  const pendingOpsRef = React.useRef<Record<string, BulkRotateOp[]>>({});
  pendingOpsRef.current = pendingOpsByFile;
  const [applyToAllFiles, setApplyToAllFiles] = useState(true);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "focus">("grid");
  const [focusPage, setFocusPage] = useState(1);
  const [focusInput, setFocusInput] = useState("1");
  const [scope, setScope] = useState<RotateScope>("all");
  const [rangeExpr, setRangeExpr] = useState("");
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeFile = files[activeFileIdx] ?? files[0] ?? null;

  useEffect(() => {
    if (activeFileIdx >= files.length && files.length > 0) {
      setActiveFileIdx(0);
    }
  }, [files.length, activeFileIdx]);

  // Render live thumbnails for the active PDF using offline PDF.js
  const activeFilePath = activeFile?.path ?? "";
  useEffect(() => {
    let cancelled = false;
    async function loadActivePdf() {
      if (!activeFilePath) return;
      if (pagesByFileRef.current[activeFilePath]?.length) {
        setFocusPage(1);
        setFocusInput("1");
        return;
      }
      setLoadingPreview(true);
      setError(null);
      try {
        const b64 = await api.readFileBase64(activeFilePath);
        if (cancelled) return;
        const bytes = base64ToUint8Array(b64);
        const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
        const rendered: PageVisualState[] = [];
        // Crisp scale so both Grid cards and Focus view look sharp
        const scale = pdf.numPages > 40 ? 0.5 : 0.85;
        for (let p = 1; p <= pdf.numPages; p++) {
          if (cancelled) {
            pdf.destroy();
            return;
          }
          const page = await pdf.getPage(p);
          const vp = page.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            rendered.push({
              pageNumber: p,
              visualDeg: 0,
              thumbUrl: canvas.toDataURL("image/jpeg", 0.84),
            });
          }
        }
        pdf.destroy();
        if (!cancelled) {
          const queued = pendingOpsRef.current[activeFilePath] ?? [];
          const withQueued = queued.reduce(
            (acc, op) => applyBulkOpToList(acc, op),
            rendered
          );
          setPagesByFile((prev) => ({ ...prev, [activeFilePath]: withQueued }));
          if (queued.length > 0) {
            setPendingOpsByFile((prev) => {
              const next = { ...prev };
              delete next[activeFilePath];
              return next;
            });
          }
          setFocusPage(1);
          setFocusInput("1");
        }
      } catch (e) {
        if (!cancelled) setError(extractErrorMessage(e));
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    }
    loadActivePdf();
    return () => {
      cancelled = true;
    };
  }, [activeFilePath]);

  const activePages = activeFile ? pagesByFile[activeFile.path] ?? [] : [];

  const targetPageSet = useMemo(() => {
    const total = activePages.length;
    if (scope === "all") return new Set(activePages.map((p) => p.pageNumber));
    if (scope === "even")
      return new Set(activePages.filter((p) => p.pageNumber % 2 === 0).map((p) => p.pageNumber));
    if (scope === "odd")
      return new Set(activePages.filter((p) => p.pageNumber % 2 === 1).map((p) => p.pageNumber));
    return parseRangeSet(rangeExpr, total);
  }, [activePages, scope, rangeExpr]);

  const applyDeltaToPages = (delta: number, singlePage?: number) => {
    if (!activeFile) return;
    if (singlePage !== undefined) {
      setPagesByFile((prev) => {
        const list = prev[activeFile.path] ?? [];
        const next = list.map((item) =>
          item.pageNumber === singlePage
            ? { ...item, visualDeg: item.visualDeg + delta }
            : item
        );
        return { ...prev, [activeFile.path]: next };
      });
      return;
    }

    const op: BulkRotateOp = { delta, scope, rangeExpr };
    if (applyToAllFiles && files.length > 1) {
      const loadedPaths = new Set(Object.keys(pagesByFileRef.current));
      setPagesByFile((prev) => {
        const next = { ...prev };
        for (const f of files) {
          if (next[f.path]?.length) {
            next[f.path] = applyBulkOpToList(next[f.path], op);
          }
        }
        return next;
      });
      setPendingOpsByFile((prev) => {
        const next = { ...prev };
        for (const f of files) {
          if (!loadedPaths.has(f.path)) {
            next[f.path] = [...(next[f.path] ?? []), op];
          }
        }
        return next;
      });
    } else {
      setPagesByFile((prev) => {
        const list = prev[activeFile.path] ?? [];
        return { ...prev, [activeFile.path]: applyBulkOpToList(list, op) };
      });
    }
  };

  const resetActiveRotations = () => {
    if (!activeFile) return;
    if (applyToAllFiles && files.length > 1) {
      setPagesByFile((prev) => {
        const next: Record<string, PageVisualState[]> = {};
        for (const [k, list] of Object.entries(prev)) {
          next[k] = list.map((p) => ({ ...p, visualDeg: 0 }));
        }
        return next;
      });
      setPendingOpsByFile({});
    } else {
      setPagesByFile((prev) => ({
        ...prev,
        [activeFile.path]: (prev[activeFile.path] ?? []).map((p) => ({ ...p, visualDeg: 0 })),
      }));
    }
  };

  const modifiedCount = useMemo(
    () => activePages.filter((p) => normDeg(p.visualDeg) !== 0).length,
    [activePages]
  );

  const handleSave = async () => {
    if (!activeFile || activePages.length === 0) return;

    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const results: JobTelemetry[] = [];
      for (const f of files) {
        const list = pagesByFileRef.current[f.path];
        if (list && list.length > 0) {
          const res = await api.pdfOrganize(
            f.path,
            list.map((p) => ({
              page_number: p.pageNumber,
              rotate_delta: normDeg(p.visualDeg),
            })),
            null
          );
          results.push(res);
        } else {
          const queued = pendingOpsRef.current[f.path] ?? [];
          if (queued.length === 0) {
            const res = await api.pdfRotate([f.path], 0, null);
            results.push(res);
          } else if (queued.every((op) => op.scope === "all")) {
            const totalDeg = normDeg(queued.reduce((acc, op) => acc + op.delta, 0));
            const res = await api.pdfRotate([f.path], totalDeg, null);
            results.push(res);
          } else {
            // Exact per-page rotation for unopened PDFs with even/odd/range ops
            const b64 = await api.readFileBase64(f.path);
            const pdf = await pdfjsLib.getDocument({ data: base64ToUint8Array(b64) }).promise;
            let virtualPages: PageVisualState[] = Array.from(
              { length: pdf.numPages },
              (_, i) => ({ pageNumber: i + 1, visualDeg: 0, thumbUrl: "" })
            );
            pdf.destroy();
            for (const op of queued) {
              virtualPages = applyBulkOpToList(virtualPages, op);
            }
            const res = await api.pdfOrganize(
              f.path,
              virtualPages.map((p) => ({
                page_number: p.pageNumber,
                rotate_delta: normDeg(p.visualDeg),
              })),
              null
            );
            results.push(res);
          }
        }
      }

      if (results.length > 0) {
        const first = results[0];
        const totalIn = results.reduce((acc, r) => acc + r.input_bytes, 0);
        const totalOut = results.reduce((acc, r) => acc + r.output_bytes, 0);
        const saved = Math.max(0, totalIn - totalOut);
        const savedPct = totalIn > 0 ? (saved / totalIn) * 100 : 0;
        const aggregated: JobTelemetry =
          results.length === 1
            ? {
                ...first,
                title: `PDF rotacionado (${activePages.length} páginas)`,
              }
            : {
                id: first.id,
                category: first.category,
                tool: "pdf_rotate",
                title: `${results.length} PDFs rotacionados`,
                input_files: results.flatMap((r) => r.input_files),
                output_files: results.flatMap((r) => r.output_files),
                input_bytes: totalIn,
                output_bytes: totalOut,
                saved_bytes: saved,
                saved_percent: savedPct,
                duration_ms: results.reduce((acc, r) => acc + r.duration_ms, 0),
                timestamp: results[results.length - 1].timestamp,
                notes: [
                  `${results.length} PDFs processados e prontos para download individual`,
                ],
              };
        setJob(aggregated);
        pushJobToast(aggregated);
        onJobDone();
      }
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro ao girar PDF", subtitle: msg });
    } finally {
      setBusy(false);
    }
  };

  const currentFocusItem =
    activePages.find((p) => p.pageNumber === focusPage) ?? activePages[0] ?? null;

  return (
    <div className="space-y-4">
      <JobResultBanner
        job={job}
        error={error}
        onDismiss={() => {
          setJob(null);
          setError(null);
        }}
      />

      {!job && (
        <>
          <DropZoneCard
            title="Selecionar um ou vários PDFs para girar"
            subtitle="Veja cada página girando em tempo real antes de salvar"
            files={files}
            onChange={(next) => {
              onChangeFiles(next);
              if (next.length === 0) {
                setPagesByFile({});
                setPendingOpsByFile({});
              }
            }}
            activeIndex={activeFileIdx}
            onSelectFile={setActiveFileIdx}
            multiple
            showPreview={false}
            filters={[{ name: "PDF", extensions: ["pdf"] }]}
          />

      {activeFile && (
        <div className="surface-card rounded-2xl overflow-hidden">
          {/* Adobe-Style Interactive Rotation Toolbar */}
          <div className="p-4 border-b border-subtle surface-subtle space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Big tactile rotation controls */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={loadingPreview || activePages.length === 0}
                  onClick={() => applyDeltaToPages(-90)}
                  className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  Girar 90° Esq.
                </button>
                <button
                  type="button"
                  disabled={loadingPreview || activePages.length === 0}
                  onClick={() => applyDeltaToPages(90)}
                  className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                  Girar 90° Dir.
                </button>
                <button
                  type="button"
                  disabled={loadingPreview || activePages.length === 0}
                  onClick={() => applyDeltaToPages(180)}
                  className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs cursor-pointer"
                >
                  180°
                </button>
                {modifiedCount > 0 && (
                  <button
                    type="button"
                    onClick={resetActiveRotations}
                    className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs text-sub cursor-pointer"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    Resetar
                  </button>
                )}
              </div>

              {/* View Mode Toggle + Save */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-xl p-0.5 surface-card border border-subtle">
                  <button
                    type="button"
                    onClick={() => setViewMode("grid")}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs cursor-pointer ${
                      viewMode === "grid" ? "sunfox-gradient text-white font-semibold" : "text-sub"
                    }`}
                  >
                    <Grid2X2 className="w-3.5 h-3.5" />
                    Grade
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("focus")}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs cursor-pointer ${
                      viewMode === "focus" ? "sunfox-gradient text-white font-semibold" : "text-sub"
                    }`}
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    Ampliado
                  </button>
                </div>

                <button
                  type="button"
                  disabled={busy || activePages.length === 0}
                  onClick={handleSave}
                  className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs cursor-pointer"
                >
                  {busy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RotateCw className="w-4 h-4" />
                  )}
                  {files.length > 1
                    ? `Aplicar rotação (${files.length} PDFs)`
                    : "Aplicar rotação"}
                </button>
              </div>
            </div>

            {/* Scope selector */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-subtle text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted mr-1">Aplicar em:</span>
                {(
                  [
                    ["all", "Todas"],
                    ["odd", "Ímpares"],
                    ["even", "Pares"],
                    ["range", "Intervalo"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setScope(id)}
                    className={`px-2.5 py-1 rounded-full text-[11px] cursor-pointer ${
                      scope === id ? "tab-btn-active" : "tab-btn"
                    }`}
                  >
                    {label}
                  </button>
                ))}
                {scope === "range" && (
                  <input
                    type="text"
                    value={rangeExpr}
                    onChange={(e) => setRangeExpr(e.target.value)}
                    placeholder="Ex.: 1-3, 5"
                    className="field-input w-36 px-2.5 py-1 text-xs ml-1"
                  />
                )}
                {files.length > 1 && (
                  <label className="inline-flex items-center gap-1.5 ml-2 pl-2 border-l border-subtle text-[11px] text-main cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={applyToAllFiles}
                      onChange={(e) => setApplyToAllFiles(e.target.checked)}
                      className="accent-orange-500 rounded cursor-pointer"
                    />
                    Girar todos os PDFs ({files.length})
                  </label>
                )}
              </div>

              <span className="text-[11px] text-sub tabular-nums">
                <strong className="text-main">{modifiedCount}</strong> de {activePages.length} página(s) girada(s)
              </span>
            </div>
          </div>

          {/* Visual Preview Stage */}
          <div className="p-5 bg-zinc-100/80 dark:bg-[#0b0b10]">
            {loadingPreview ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-xs text-sub">
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-icon)]" />
                  Carregando visualização interativa das páginas...
                </div>
                <SkeletonThumbGrid count={8} />
              </div>
            ) : viewMode === "grid" ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4 max-h-[500px] overflow-y-auto pr-1">
                {activePages.map((p) => {
                  const deg = normDeg(p.visualDeg);
                  const isSideways = deg === 90 || deg === 270;
                  const isTargeted = targetPageSet.has(p.pageNumber);
                  return (
                    <div
                      key={p.pageNumber}
                      className={`surface-card rounded-2xl p-3 flex flex-col items-center gap-2.5 transition ${
                        deg !== 0
                          ? "ring-2 ring-orange-400/80"
                          : isTargeted
                          ? "border-[var(--border-strong)]"
                          : "opacity-60"
                      }`}
                    >
                      <div className="w-full flex items-center justify-between text-[11px] tabular-nums">
                        <span className="font-semibold text-main">Pág. {p.pageNumber}</span>
                        {deg !== 0 ? (
                          <span className="pill-accent px-1.5 py-0.5 rounded text-[10px] font-semibold">
                            {deg}°
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted">Original</span>
                        )}
                      </div>

                      {/* Animated Square Stage so 90°/270° rotation NEVER clips */}
                      <button
                        type="button"
                        onClick={() => {
                          setFocusPage(p.pageNumber);
                          setFocusInput(String(p.pageNumber));
                          setViewMode("focus");
                        }}
                        title="Clique para ampliar esta página"
                        className="w-full aspect-square rounded-xl bg-zinc-200/75 dark:bg-zinc-900/90 flex items-center justify-center overflow-hidden p-2 cursor-pointer"
                      >
                        <img
                          src={p.thumbUrl}
                          alt={`Página ${p.pageNumber}`}
                          style={{
                            transform: `rotate(${p.visualDeg}deg) scale(${isSideways ? 0.88 : 1})`,
                          }}
                          className="max-w-full max-h-full object-contain rounded shadow-sm transition-transform duration-300 ease-out"
                        />
                      </button>

                      {/* Individual Per-Page Left/Right Rotate Buttons */}
                      <div className="w-full grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => applyDeltaToPages(-90, p.pageNumber)}
                          title="Girar esta página 90° para esquerda"
                          className="btn-secondary inline-flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                          -90°
                        </button>
                        <button
                          type="button"
                          onClick={() => applyDeltaToPages(90, p.pageNumber)}
                          title="Girar esta página 90° para direita"
                          className="btn-secondary inline-flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] cursor-pointer"
                        >
                          <RotateCw className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                          +90°
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              currentFocusItem && (
                <div className="flex flex-col items-center gap-4">
                  {/* Single Page Focus Navigation */}
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      disabled={focusPage <= 1}
                      onClick={() => {
                        const next = Math.max(1, focusPage - 1);
                        setFocusPage(next);
                        setFocusInput(String(next));
                      }}
                      className="btn-secondary p-2 rounded-xl disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const parsed = parseInt(focusInput, 10);
                        if (!Number.isNaN(parsed)) {
                          const clamped = Math.max(1, Math.min(activePages.length, parsed));
                          setFocusPage(clamped);
                          setFocusInput(String(clamped));
                        }
                      }}
                      className="inline-flex items-center gap-1.5 text-xs text-sub"
                    >
                      <span>Página</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={focusInput}
                        onChange={(e) => setFocusInput(e.target.value.replace(/[^0-9]/g, ""))}
                        className="field-input w-12 px-2 py-1 text-center font-semibold tabular-nums"
                      />
                      <span className="tabular-nums text-muted">de {activePages.length}</span>
                    </form>

                    <button
                      type="button"
                      disabled={focusPage >= activePages.length}
                      onClick={() => {
                        const next = Math.min(activePages.length, focusPage + 1);
                        setFocusPage(next);
                        setFocusInput(String(next));
                      }}
                      className="btn-secondary p-2 rounded-xl disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>

                    <span className="pill-accent px-2.5 py-1 rounded-lg text-xs font-semibold tabular-nums">
                      Rotação atual: {normDeg(currentFocusItem.visualDeg)}°
                    </span>
                  </div>

                  {/* Large Live Rotating Sheet */}
                  <div className="w-full max-w-2xl h-[440px] rounded-2xl surface-card flex items-center justify-center overflow-hidden p-6">
                    <img
                      src={currentFocusItem.thumbUrl}
                      alt={`Página ${currentFocusItem.pageNumber}`}
                      style={{
                        transform: `rotate(${currentFocusItem.visualDeg}deg) scale(${
                          normDeg(currentFocusItem.visualDeg) === 90 ||
                          normDeg(currentFocusItem.visualDeg) === 270
                            ? 0.84
                            : 1
                        })`,
                      }}
                      className="max-w-full max-h-full object-contain rounded-md shadow-lg transition-transform duration-300 ease-out"
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => applyDeltaToPages(-90, currentFocusItem.pageNumber)}
                      className="btn-secondary inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4 text-[var(--accent-icon)]" />
                      Girar esta página à esquerda (-90°)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyDeltaToPages(90, currentFocusItem.pageNumber)}
                      className="btn-secondary inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs cursor-pointer"
                    >
                      <RotateCw className="w-4 h-4 text-[var(--accent-icon)]" />
                      Girar esta página à direita (+90°)
                    </button>
                  </div>
                </div>
              )
            )}
          </div>
        </div>
          )}
        </>
      )}
    </div>
  );
};
