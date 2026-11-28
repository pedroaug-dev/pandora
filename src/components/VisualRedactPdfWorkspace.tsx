import React, { useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  EyeOff,
  Loader2,
  ShieldAlert,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry, PdfVisualOverlay } from "@/types/pandora";
import { api, extractErrorMessage, pickSaveFile } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import {
  base64ToUint8Array,
  describeScope,
  resolveScopePages,
  type PageScopeMode,
} from "@/utils/pdfPageScope";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface VisualRedactPdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

interface RedactBox {
  id: string;
  originPage: number;
  xNorm: number;
  yNorm: number;
  wNorm: number;
  hNorm: number;
  scopeMode: PageScopeMode;
  customPages: string;
}

/**
 * Dedicated LGPD Redaction Workspace (permanently covers sensitive data with solid black rectangles).
 */
export const VisualRedactPdfWorkspace: React.FC<VisualRedactPdfWorkspaceProps> = ({
  files,
  onChangeFiles,
  onJobDone,
}) => {
  const { pushJobToast, pushToast } = useToasts();
  const activeFile = files[0] ?? null;

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [totalPages, setTotalPages] = useState(0);
  const [zoom, setZoom] = useState(1.0);
  const [pageImg, setPageImg] = useState<string | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);

  const [boxes, setBoxes] = useState<RedactBox[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [defaultScope, setDefaultScope] = useState<PageScopeMode>("current");
  const [defaultCustomPages, setDefaultCustomPages] = useState("1");

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loaded: pdfjsLib.PDFDocumentProxy | null = null;
    async function load() {
      if (!activeFile) {
        setPdfDoc(null);
        setPageImg(null);
        setTotalPages(0);
        setBoxes([]);
        return;
      }
      setLoadingPage(true);
      setError(null);
      setJob(null);
      setBoxes([]);
      setSelectedId(null);
      setPageNum(1);
      setPageInput("1");
      try {
        const b64 = await api.readFileBase64(activeFile.path);
        if (cancelled) return;
        const doc = await pdfjsLib.getDocument({ data: base64ToUint8Array(b64) }).promise;
        if (cancelled) {
          doc.destroy();
          return;
        }
        loaded = doc;
        setPdfDoc(doc);
        setTotalPages(doc.numPages);
      } catch (e) {
        if (!cancelled) setError(extractErrorMessage(e));
      } finally {
        if (!cancelled) setLoadingPage(false);
      }
    }
    load();
    return () => {
      cancelled = true;
      loaded?.destroy();
    };
  }, [activeFile?.path]);

  useEffect(() => {
    let cancelled = false;
    async function render() {
      if (!pdfDoc || totalPages === 0) return;
      setLoadingPage(true);
      try {
        const page = await pdfDoc.getPage(Math.max(1, Math.min(totalPages, pageNum)));
        if (cancelled) return;
        const vp = page.getViewport({ scale: 1.35 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          if (!cancelled) setPageImg(canvas.toDataURL("image/png"));
        }
      } catch (e) {
        if (!cancelled) setError(extractErrorMessage(e));
      } finally {
        if (!cancelled) setLoadingPage(false);
      }
    }
    render();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNum, totalPages]);

  const jumpToPage = (target: number) => {
    if (totalPages <= 0) return;
    const clamped = Math.max(1, Math.min(totalPages, target));
    setPageNum(clamped);
    setPageInput(String(clamped));
  };

  const getStageNorm = (clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (clientY - r.top) / r.height)),
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getStageNorm(e.clientX, e.clientY);
    setDragBox({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    const pt = getStageNorm(e.clientX, e.clientY);
    setDragBox((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
  };

  const handleStagePointerUp = () => {
    if (!dragBox) return;
    const b = dragBox;
    setDragBox(null);

    let x = Math.min(b.startX, b.curX);
    let y = Math.min(b.startY, b.curY);
    let w = Math.abs(b.curX - b.startX);
    let h = Math.abs(b.curY - b.startY);
    if (w < 0.02 && h < 0.012) {
      w = 0.25;
      h = 0.032;
      x = Math.max(0, Math.min(1 - w, b.startX - w / 2));
      y = Math.max(0, Math.min(1 - h, b.startY - h / 2));
    } else {
      w = Math.max(0.025, Math.min(1 - x, w));
      h = Math.max(0.014, Math.min(1 - y, h));
    }

    const id = `red_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setBoxes((prev) => [
      ...prev,
      {
        id,
        originPage: pageNum,
        xNorm: x,
        yNorm: y,
        wNorm: w,
        hNorm: h,
        scopeMode: defaultScope,
        customPages: defaultCustomPages || String(pageNum),
      },
    ]);
    setSelectedId(id);
  };

  const visibleOnPage = useMemo(() => {
    return boxes.filter((b) =>
      resolveScopePages(b.scopeMode, b.originPage, totalPages, b.customPages).includes(pageNum)
    );
  }, [boxes, pageNum, totalPages]);

  const selectedBox = boxes.find((b) => b.id === selectedId) ?? boxes[boxes.length - 1] ?? null;

  const handleSave = async (choosePath: boolean) => {
    if (!activeFile || boxes.length === 0) return;
    let customOut: string | null = null;
    if (choosePath) {
      const stem = activeFile.name.replace(/\.pdf$/i, "");
      customOut = await pickSaveFile({
        title: "Salvar PDF ocultado (LGPD) como",
        defaultPath: `${stem}_lgpd.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!customOut) return;
    }

    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const overlays: PdfVisualOverlay[] = [];
      for (const b of boxes) {
        const pages = resolveScopePages(b.scopeMode, b.originPage, totalPages, b.customPages);
        for (const p of pages) {
          overlays.push({
            page_number: p,
            kind: "redaction",
            x_norm: b.xNorm,
            y_norm: b.yNorm,
            w_norm: b.wNorm,
            h_norm: b.hNorm,
            text: null,
            font_size: null,
            image_base64: null,
          });
        }
      }
      const res = await api.pdfAnnotate(
        activeFile.path,
        overlays,
        customOut ?? activeFile.path.replace(/\.pdf$/i, "_ocultado.pdf")
      );
      setJob(res);
      pushJobToast(res);
      onJobDone();
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro ao aplicar tarjas LGPD", subtitle: msg });
    } finally {
      setBusy(false);
    }
  };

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
            title="Selecionar PDF para ocultar dados sensíveis (LGPD)"
            subtitle="Arraste sobre CPFs, endereços, telefones ou valores para aplicar tarja preta sólida"
            files={files}
            onChange={onChangeFiles}
            multiple={false}
            showPreview={false}
            filters={[{ name: "PDF", extensions: ["pdf"] }]}
          />

          {activeFile && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-8 surface-card rounded-2xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-subtle surface-subtle flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={pageNum <= 1}
                  onClick={() => jumpToPage(pageNum - 1)}
                  className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const parsed = parseInt(pageInput, 10);
                    if (!Number.isNaN(parsed)) jumpToPage(parsed);
                    else setPageInput(String(pageNum));
                  }}
                  className="inline-flex items-center gap-1.5 text-xs text-sub"
                >
                  <span>Página</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ""))}
                    onBlur={() => {
                      const parsed = parseInt(pageInput, 10);
                      if (!Number.isNaN(parsed)) jumpToPage(parsed);
                      else setPageInput(String(pageNum));
                    }}
                    className="field-input w-12 px-2 py-1 text-center font-semibold tabular-nums"
                  />
                  <span className="tabular-nums text-muted">de {totalPages || "—"}</span>
                </form>
                <button
                  type="button"
                  disabled={pageNum >= totalPages}
                  onClick={() => jumpToPage(pageNum + 1)}
                  className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <span className="text-[11px] font-medium text-sub">
                Clique e arraste para aplicar tarja preta
              </span>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={zoom <= 0.75}
                  onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.15).toFixed(2)))}
                  className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] text-sub w-10 text-center tabular-nums">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  disabled={zoom >= 1.5}
                  onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.15).toFixed(2)))}
                  className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="p-4 pb-8 bg-zinc-200/70 dark:bg-[#0b0b10] h-[78vh] min-h-[720px] max-h-[980px] overflow-auto flex justify-center items-start">
              {loadingPage && !pageImg ? (
                <div className="py-24 flex items-center gap-2 text-xs text-sub">
                  <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-icon)]" />
                  Renderizando página...
                </div>
              ) : (
                pageImg && (
                  <div
                    ref={stageRef}
                    onPointerDown={handleStagePointerDown}
                    onPointerMove={handleStagePointerMove}
                    onPointerUp={handleStagePointerUp}
                    style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: `${Math.round(zoom * 780)}px` }}
                    className="relative h-fit self-start bg-white rounded-md shadow-lg border border-black/15 cursor-crosshair select-none touch-none shrink-0"
                  >
                    <img
                      src={pageImg}
                      alt={`Página ${pageNum}`}
                      draggable={false}
                      className="w-full h-auto block pointer-events-none rounded-md"
                    />
                    {visibleOnPage.map((b) => (
                      <div
                        key={b.id}
                        onPointerDown={(ev) => {
                          ev.stopPropagation();
                          setSelectedId(b.id);
                        }}
                        style={{
                          left: `${b.xNorm * 100}%`,
                          top: `${b.yNorm * 100}%`,
                          width: `${b.wNorm * 100}%`,
                          height: `${b.hNorm * 100}%`,
                        }}
                        className={`absolute bg-black ${
                          selectedBox?.id === b.id ? "ring-2 ring-orange-500" : ""
                        }`}
                      >
                        <button
                          type="button"
                          onPointerDown={(ev) => ev.stopPropagation()}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setBoxes((prev) => prev.filter((x) => x.id !== b.id));
                          }}
                          className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                    {dragBox && (
                      <div
                        style={{
                          left: `${Math.min(dragBox.startX, dragBox.curX) * 100}%`,
                          top: `${Math.min(dragBox.startY, dragBox.curY) * 100}%`,
                          width: `${Math.abs(dragBox.curX - dragBox.startX) * 100}%`,
                          height: `${Math.abs(dragBox.curY - dragBox.startY) * 100}%`,
                        }}
                        className="absolute bg-black/75 border-2 border-dashed border-orange-500 pointer-events-none"
                      />
                    )}
                  </div>
                )
              )}
            </div>
          </div>

          <div className="lg:col-span-4 surface-card rounded-2xl p-4 space-y-4 text-xs">
            <div className="surface-subtle rounded-xl p-3 flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-[var(--accent-icon)] shrink-0 mt-0.5" />
              <p className="text-[11px] text-sub leading-relaxed">
                Cada tarja preta demarcada oculta permanentemente a área visual selecionada no novo PDF gerado (o original permanece intacto).
              </p>
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-main">Escopo da tarja</div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["current", `Somente pág. ${pageNum}`],
                    ["all", "Todas"],
                    ["custom", "Páginas específicas"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setDefaultScope(id);
                      if (selectedBox) {
                        setBoxes((prev) =>
                          prev.map((x) => (x.id === selectedBox.id ? { ...x, scopeMode: id } : x))
                        );
                      }
                    }}
                    className={`px-2.5 py-1 rounded-full text-[11px] cursor-pointer ${
                      (selectedBox?.scopeMode ?? defaultScope) === id ? "tab-btn-active" : "tab-btn"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {(selectedBox?.scopeMode ?? defaultScope) === "custom" && (
                <input
                  type="text"
                  value={selectedBox?.customPages ?? defaultCustomPages}
                  onChange={(e) => {
                    const v = e.target.value;
                    setDefaultCustomPages(v);
                    if (selectedBox) {
                      setBoxes((prev) =>
                        prev.map((x) => (x.id === selectedBox.id ? { ...x, customPages: v } : x))
                      );
                    }
                  }}
                  placeholder="Ex.: 1, 3-5, 10"
                  className="field-input w-full px-2.5 py-1.5 text-xs"
                />
              )}
            </div>

            <div className="pt-2 border-t border-subtle space-y-2">
              <div className="flex items-center justify-between text-[11px] text-sub">
                <span>{boxes.length} tarja(s) demarcada(s)</span>
                {boxes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setBoxes([])}
                    className="inline-flex items-center gap-1 text-muted hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    Limpar tudo
                  </button>
                )}
              </div>

              {boxes.length > 0 && (
                <div className="max-h-32 overflow-y-auto space-y-1">
                  {boxes.map((b, idx) => (
                    <div
                      key={b.id}
                      onClick={() => {
                        setSelectedId(b.id);
                        jumpToPage(b.originPage);
                      }}
                      className={`px-2.5 py-1 rounded-lg flex items-center justify-between text-[11px] cursor-pointer ${
                        selectedBox?.id === b.id ? "option-card-active" : "surface-subtle"
                      }`}
                    >
                      <span className="truncate text-main">
                        Tarja #{idx + 1} •{" "}
                        {describeScope(b.scopeMode, b.originPage, totalPages, b.customPages)}
                      </span>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setBoxes((prev) => prev.filter((x) => x.id !== b.id));
                        }}
                        className="text-muted hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                disabled={busy || boxes.length === 0}
                onClick={() => handleSave(false)}
                className="btn-primary w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <EyeOff className="w-4 h-4" />}
                Aplicar tarjas e salvar PDF
              </button>
              <button
                type="button"
                disabled={busy || boxes.length === 0}
                onClick={() => handleSave(true)}
                className="btn-secondary w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                Salvar como...
              </button>
            </div>
          </div>
        </div>
          )}
        </>
      )}
    </div>
  );
};
