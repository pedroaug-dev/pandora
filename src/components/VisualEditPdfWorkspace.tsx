import React, { useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  Bold,
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  Highlighter,
  ImagePlus,
  Loader2,
  Pencil,
  Save,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry, PdfVisualOverlay } from "@/types/pandora";
import {
  api,
  extractErrorMessage,
  pickFiles,
  pickSaveFile,
} from "@/services/tauriApi";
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

interface VisualEditPdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

type EditToolMode = "text" | "highlight" | "rect" | "whiteout" | "image_png" | "freehand";

interface EditItem {
  id: string;
  originPage: number;
  kind: "text" | "highlight" | "rect" | "whiteout" | "image_png";
  xNorm: number;
  yNorm: number;
  wNorm: number;
  hNorm: number;
  text?: string;
  fontSize?: number;
  bold?: boolean;
  colorHex?: string;
  opacity?: number;
  borderWidth?: number;
  imageBase64?: string;
  scopeMode: PageScopeMode;
  customPages: string;
}

const EDIT_COLORS = [
  "#111827",
  "#1d4ed8",
  "#dc2626",
  "#15803d",
  "#ea580c",
];

const HIGHLIGHT_COLORS = [
  { label: "Amarelo", hex: "#facc15" },
  { label: "Verde", hex: "#4ade80" },
  { label: "Azul", hex: "#60a5fa" },
  { label: "Laranja", hex: "#fb923c" },
  { label: "Rosa", hex: "#f472b6" },
];

/**
 * Dedicated Exclusive PDF Editor Workspace (100% separate from Assinar PDF and Ocultar LGPD):
 * - Free multi-line Text (font size, bold, color)
 * - Translucent Highlighter (5 colors)
 * - Bordered Rectangle Box (color + stroke width)
 * - Whiteout Cover (erase/cover existing PDF text cleanly to type over it)
 * - Image / Stamp insertion (PNG/JPG)
 * - Direct Freehand Ink Drawing on the page (auto-cropped transparent PNG)
 * - Click-and-Drag area demarcation + per-item page scope
 */
export const VisualEditPdfWorkspace: React.FC<VisualEditPdfWorkspaceProps> = ({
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

  // Exclusive Edit Tools State
  const [tool, setTool] = useState<EditToolMode>("text");
  const [textValue, setTextValue] = useState("Novo texto editado");
  const [fontSize, setFontSize] = useState(14);
  const [isBold, setIsBold] = useState(false);
  const [inkColor, setInkColor] = useState(EDIT_COLORS[0]);
  const [highlightColor, setHighlightColor] = useState(HIGHLIGHT_COLORS[0].hex);
  const [borderWidth, setBorderWidth] = useState(2);
  const [freehandWidth, setFreehandWidth] = useState(3);
  const [stampImgUrl, setStampImgUrl] = useState<string | null>(null);
  const [stampImgName, setStampImgName] = useState<string>("");

  const [defaultScope, setDefaultScope] = useState<PageScopeMode>("current");
  const [defaultCustomPages, setDefaultCustomPages] = useState("1");

  const [items, setItems] = useState<EditItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [freehandPts, setFreehandPts] = useState<Array<{ x: number; y: number }>>([]);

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
        setItems([]);
        setSelectedId(null);
        return;
      }
      setLoadingPage(true);
      setError(null);
      setJob(null);
      setItems([]);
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

  const handleImportImage = async () => {
    const picked = await pickFiles({
      multiple: false,
      title: "Importar imagem ou carimbo (PNG/JPG)",
      filters: [{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (!picked[0]) return;
    try {
      const b64 = await api.readFileBase64(picked[0]);
      const ext = picked[0].toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      setStampImgUrl(`data:${ext};base64,${b64}`);
      setStampImgName(picked[0].split("\\").pop() ?? "imagem");
    } catch (e) {
      setError(extractErrorMessage(e));
    }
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
    if (tool === "image_png" && !stampImgUrl) {
      setError("Importe uma imagem ou carimbo antes de demarcar a área no PDF.");
      return;
    }
    if (tool === "text" && !textValue.trim()) {
      setError("Digite o texto desejado no painel lateral antes de posicioná-lo na página.");
      return;
    }
    setError(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getStageNorm(e.clientX, e.clientY);
    if (tool === "freehand") {
      setFreehandPts([pt]);
    } else {
      setDragBox({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = getStageNorm(e.clientX, e.clientY);
    if (tool === "freehand" && freehandPts.length > 0) {
      setFreehandPts((prev) => [...prev, pt]);
    } else if (dragBox) {
      setDragBox((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
    }
  };

  const handleStagePointerUp = () => {
    if (tool === "freehand" && freehandPts.length > 1) {
      const pts = freehandPts;
      setFreehandPts([]);

      let minX = 1,
        minY = 1,
        maxX = 0,
        maxY = 0;
      for (const p of pts) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      const pad = 0.012;
      const x0 = Math.max(0, minX - pad);
      const y0 = Math.max(0, minY - pad);
      const x1 = Math.min(1, maxX + pad);
      const y1 = Math.min(1, maxY + pad);
      const wNorm = Math.max(0.03, x1 - x0);
      const hNorm = Math.max(0.02, y1 - y0);

      // Render freehand stroke into crisp transparent PNG
      const c = document.createElement("canvas");
      c.width = Math.max(64, Math.round(wNorm * 1200));
      c.height = Math.max(48, Math.round(hNorm * 1600));
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.strokeStyle = inkColor;
        ctx.lineWidth = freehandWidth * 2.2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        pts.forEach((p, idx) => {
          const px = ((p.x - x0) / wNorm) * c.width;
          const py = ((p.y - y0) / hNorm) * c.height;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        const id = `ed_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        setItems((prev) => [
          ...prev,
          {
            id,
            originPage: pageNum,
            kind: "image_png",
            xNorm: x0,
            yNorm: y0,
            wNorm,
            hNorm,
            imageBase64: c.toDataURL("image/png"),
            scopeMode: defaultScope,
            customPages: defaultCustomPages || String(pageNum),
          },
        ]);
        setSelectedId(id);
      }
      return;
    }

    if (!dragBox) return;
    const box = dragBox;
    setDragBox(null);

    let x = Math.min(box.startX, box.curX);
    let y = Math.min(box.startY, box.curY);
    let w = Math.abs(box.curX - box.startX);
    let h = Math.abs(box.curY - box.startY);

    if (w < 0.02 && h < 0.015) {
      if (tool === "text") {
        w = 0.36;
        h = 0.055;
      } else if (tool === "highlight") {
        w = 0.34;
        h = 0.032;
      } else if (tool === "whiteout") {
        w = 0.28;
        h = 0.04;
      } else {
        w = 0.24;
        h = 0.14;
      }
      x = Math.max(0, Math.min(1 - w, box.startX - w / 2));
      y = Math.max(0, Math.min(1 - h, box.startY - h / 2));
    } else {
      w = Math.max(0.03, Math.min(1 - x, w));
      h = Math.max(0.018, Math.min(1 - y, h));
    }

    const id = `ed_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nextItem: EditItem = {
      id,
      originPage: pageNum,
      kind: tool === "freehand" ? "image_png" : tool,
      xNorm: x,
      yNorm: y,
      wNorm: w,
      hNorm: h,
      text: tool === "text" ? textValue : undefined,
      fontSize: tool === "text" ? fontSize : undefined,
      bold: tool === "text" ? isBold : undefined,
      colorHex: tool === "highlight" ? highlightColor : inkColor,
      opacity: tool === "highlight" ? 0.35 : 1.0,
      borderWidth: tool === "rect" ? borderWidth : undefined,
      imageBase64: tool === "image_png" ? stampImgUrl ?? undefined : undefined,
      scopeMode: defaultScope,
      customPages: defaultCustomPages || String(pageNum),
    };
    setItems((prev) => [...prev, nextItem]);
    setSelectedId(id);
  };

  const visibleOnPage = useMemo(() => {
    return items
      .map((item) => {
        const pages = resolveScopePages(
          item.scopeMode,
          item.originPage,
          totalPages,
          item.customPages
        );
        return { item, pages, hitsCurrent: pages.includes(pageNum) };
      })
      .filter((x) => x.hitsCurrent);
  }, [items, pageNum, totalPages]);

  const selectedItem = items.find((i) => i.id === selectedId) ?? items[items.length - 1] ?? null;

  const handleSave = async (choosePath: boolean) => {
    if (!activeFile || items.length === 0) return;
    let customOut: string | null = null;
    if (choosePath) {
      const stem = activeFile.name.replace(/\.pdf$/i, "");
      customOut = await pickSaveFile({
        title: "Salvar PDF editado como",
        defaultPath: `${stem}_editado.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!customOut) return;
    }

    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const overlays: PdfVisualOverlay[] = [];
      for (const it of items) {
        const pages = resolveScopePages(
          it.scopeMode,
          it.originPage,
          totalPages,
          it.customPages
        );
        for (const p of pages) {
          overlays.push({
            page_number: p,
            kind: it.kind,
            x_norm: it.xNorm,
            y_norm: it.yNorm,
            w_norm: it.wNorm,
            h_norm: it.hNorm,
            text: it.text ?? null,
            font_size: it.fontSize ?? null,
            image_base64: it.imageBase64 ?? null,
            color_hex: it.colorHex ?? null,
            opacity: it.opacity ?? null,
            bold: it.bold ?? null,
            border_width: it.borderWidth ?? null,
          });
        }
      }
      const res = await api.pdfAnnotate(activeFile.path, overlays, customOut);
      setJob(res);
      pushJobToast(res);
      onJobDone();
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro ao salvar PDF editado", subtitle: msg });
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
            title="Selecionar PDF para editar conteúdo"
            subtitle="Adicione texto, marca-texto, caixas, corretivo branco, imagens ou anotações livres direto sobre a página"
            files={files}
            onChange={onChangeFiles}
            multiple={false}
            showPreview={false}
            filters={[{ name: "PDF", extensions: ["pdf"] }]}
          />

          {activeFile && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* LEFT: INTERACTIVE PDF CANVAS */}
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

              <span className="text-[11px] font-medium text-[var(--accent-text)]">
                {tool === "freehand"
                  ? "Desenhe livremente direto sobre o PDF"
                  : "Clique e arraste na página para aplicar"}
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

                    {/* Existing Edit Items on Current Page */}
                    {visibleOnPage.map(({ item }) => {
                      const isSel = item.id === selectedItem?.id;
                      return (
                        <div
                          key={item.id}
                          onPointerDown={(ev) => {
                            ev.stopPropagation();
                            setSelectedId(item.id);
                          }}
                          style={{
                            left: `${item.xNorm * 100}%`,
                            top: `${item.yNorm * 100}%`,
                            width: `${item.wNorm * 100}%`,
                            height: `${item.hNorm * 100}%`,
                            backgroundColor:
                              item.kind === "whiteout"
                                ? "#ffffff"
                                : item.kind === "highlight"
                                ? `${item.colorHex ?? "#facc15"}59`
                                : undefined,
                            borderColor:
                              item.kind === "rect"
                                ? item.colorHex ?? "#ea580c"
                                : isSel
                                ? "#ea580c"
                                : undefined,
                            borderWidth:
                              item.kind === "rect" ? `${item.borderWidth ?? 2}px` : undefined,
                          }}
                          className={`absolute rounded-sm flex items-start justify-start ${
                            item.kind === "rect"
                              ? "border-solid"
                              : item.kind === "whiteout"
                              ? "border border-dashed border-zinc-400"
                              : isSel
                              ? "ring-2 ring-orange-500"
                              : "hover:ring-1 hover:ring-orange-400"
                          }`}
                        >
                          {item.kind === "text" && (
                            <div
                              style={{
                                color: item.colorHex ?? "#111827",
                                fontSize: `${Math.max(10, (item.fontSize ?? 14) * 0.92)}px`,
                                fontWeight: item.bold ? 700 : 400,
                              }}
                              className="w-full h-full px-1 leading-snug whitespace-pre-wrap overflow-hidden pointer-events-none"
                            >
                              {item.text}
                            </div>
                          )}
                          {item.kind === "image_png" && item.imageBase64 && (
                            <img
                              src={item.imageBase64}
                              alt="Elemento"
                              draggable={false}
                              className="w-full h-full object-contain pointer-events-none"
                            />
                          )}
                          <button
                            type="button"
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setItems((prev) => prev.filter((x) => x.id !== item.id));
                            }}
                            className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow hover:bg-red-700 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}

                    {/* Live Drag Box Preview */}
                    {dragBox && (
                      <div
                        style={{
                          left: `${Math.min(dragBox.startX, dragBox.curX) * 100}%`,
                          top: `${Math.min(dragBox.startY, dragBox.curY) * 100}%`,
                          width: `${Math.abs(dragBox.curX - dragBox.startX) * 100}%`,
                          height: `${Math.abs(dragBox.curY - dragBox.startY) * 100}%`,
                          backgroundColor:
                            tool === "highlight"
                              ? `${highlightColor}66`
                              : tool === "whiteout"
                              ? "rgba(255,255,255,0.9)"
                              : "rgba(234,88,12,0.12)",
                        }}
                        className="absolute border-2 border-dashed border-orange-500 rounded-sm pointer-events-none"
                      />
                    )}

                    {/* Live Freehand SVG Trail */}
                    {freehandPts.length > 1 && (
                      <svg
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        className="absolute inset-0 w-full h-full pointer-events-none"
                      >
                        <polyline
                          fill="none"
                          stroke={inkColor}
                          strokeWidth={freehandWidth * 1.6}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points={freehandPts
                            .map((p) => `${p.x * 1000},${p.y * 1000}`)
                            .join(" ")}
                        />
                      </svg>
                    )}
                  </div>
                )
              )}
            </div>
          </div>

          {/* RIGHT: EXCLUSIVE PDF EDITOR TOOLBOX */}
          <div className="lg:col-span-4 space-y-3.5">
            <div className="surface-card rounded-2xl p-4 space-y-3.5">
              <div className="text-xs font-semibold text-main">Ferramentas de edição</div>

              <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                {(
                  [
                    ["text", "Texto", <Type className="w-4 h-4" />],
                    ["highlight", "Destacar", <Highlighter className="w-4 h-4" />],
                    ["rect", "Caixa", <Square className="w-4 h-4" />],
                    ["whiteout", "Corretivo", <Eraser className="w-4 h-4" />],
                    ["image_png", "Imagem", <ImagePlus className="w-4 h-4" />],
                    ["freehand", "Desenho", <Pencil className="w-4 h-4" />],
                  ] as const
                ).map(([id, label, icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTool(id)}
                    className={`py-2 px-2 rounded-xl flex flex-col items-center gap-1 cursor-pointer ${
                      tool === id ? "tab-btn-active" : "tab-btn"
                    }`}
                  >
                    {icon}
                    {label}
                  </button>
                ))}
              </div>

              {/* Tool-specific Properties */}
              <div className="pt-2 border-t border-subtle space-y-3 text-xs">
                {tool === "text" && (
                  <>
                    <div>
                      <label className="text-muted block mb-1">Texto (aceita várias linhas)</label>
                      <textarea
                        rows={3}
                        value={textValue}
                        onChange={(e) => setTextValue(e.target.value)}
                        className="field-input w-full px-3 py-2 text-xs"
                        placeholder="Digite o texto para inserir..."
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sub">Fonte: {fontSize} pt</span>
                      <button
                        type="button"
                        onClick={() => setIsBold((v) => !v)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer ${
                          isBold ? "tab-btn-active" : "tab-btn"
                        }`}
                      >
                        <Bold className="w-3.5 h-3.5" />
                        Negrito
                      </button>
                    </div>
                    <input
                      type="range"
                      min="8"
                      max="48"
                      value={fontSize}
                      onChange={(e) => setFontSize(Number(e.target.value))}
                      className="w-full accent-orange-500"
                    />
                    <div className="flex items-center gap-2">
                      <span className="text-muted">Cor:</span>
                      {EDIT_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setInkColor(hex)}
                          className={`w-5 h-5 rounded-full border-2 cursor-pointer ${
                            inkColor === hex ? "border-orange-500 scale-110" : "border-zinc-300"
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </>
                )}

                {tool === "highlight" && (
                  <div className="space-y-2">
                    <span className="text-muted block">Cor do marca-texto:</span>
                    <div className="flex flex-wrap gap-2">
                      {HIGHLIGHT_COLORS.map((c) => (
                        <button
                          key={c.hex}
                          type="button"
                          onClick={() => setHighlightColor(c.hex)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer ${
                            highlightColor === c.hex ? "option-card-active" : "option-card"
                          }`}
                        >
                          <span
                            className="w-3 h-3 rounded-full"
                            style={{ backgroundColor: c.hex }}
                          />
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {tool === "rect" && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-muted">Cor da borda:</span>
                      {EDIT_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setInkColor(hex)}
                          className={`w-5 h-5 rounded-full border-2 cursor-pointer ${
                            inkColor === hex ? "border-orange-500 scale-110" : "border-zinc-300"
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    <div>
                      <label className="text-sub block mb-1">
                        Espessura da borda: {borderWidth} pt
                      </label>
                      <input
                        type="range"
                        min="1"
                        max="6"
                        value={borderWidth}
                        onChange={(e) => setBorderWidth(Number(e.target.value))}
                        className="w-full accent-orange-500"
                      />
                    </div>
                  </div>
                )}

                {tool === "whiteout" && (
                  <p className="text-sub leading-relaxed">
                    Arraste sobre um texto antigo no PDF para cobri-lo com retângulo branco opaco. Depois use a ferramenta <strong className="text-main">Texto</strong> para escrever por cima.
                  </p>
                )}

                {tool === "image_png" && (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={handleImportImage}
                      className="btn-secondary w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs cursor-pointer"
                    >
                      <ImagePlus className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                      {stampImgName ? `Trocar: ${stampImgName}` : "Selecionar imagem / carimbo"}
                    </button>
                    {stampImgUrl && (
                      <div className="h-20 rounded-xl border border-subtle bg-white flex items-center justify-center p-2">
                        <img
                          src={stampImgUrl}
                          alt="Prévia"
                          className="max-h-full max-w-full object-contain"
                        />
                      </div>
                    )}
                  </div>
                )}

                {tool === "freehand" && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-muted">Cor do traço:</span>
                      {EDIT_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setInkColor(hex)}
                          className={`w-5 h-5 rounded-full border-2 cursor-pointer ${
                            inkColor === hex ? "border-orange-500 scale-110" : "border-zinc-300"
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    <div>
                      <label className="text-sub block mb-1">
                        Espessura: {freehandWidth} px
                      </label>
                      <input
                        type="range"
                        min="1"
                        max="8"
                        value={freehandWidth}
                        onChange={(e) => setFreehandWidth(Number(e.target.value))}
                        className="w-full accent-orange-500"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Scope + Applied Elements List + Save */}
            <div className="surface-card rounded-2xl p-4 space-y-3 text-xs">
              <div className="font-semibold text-main">Escopo do elemento</div>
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
                      if (selectedItem) {
                        setItems((prev) =>
                          prev.map((x) => (x.id === selectedItem.id ? { ...x, scopeMode: id } : x))
                        );
                      }
                    }}
                    className={`px-2.5 py-1 rounded-full text-[11px] cursor-pointer ${
                      (selectedItem?.scopeMode ?? defaultScope) === id ? "tab-btn-active" : "tab-btn"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {(selectedItem?.scopeMode ?? defaultScope) === "custom" && (
                <input
                  type="text"
                  value={selectedItem?.customPages ?? defaultCustomPages}
                  onChange={(e) => {
                    const v = e.target.value;
                    setDefaultCustomPages(v);
                    if (selectedItem) {
                      setItems((prev) =>
                        prev.map((x) => (x.id === selectedItem.id ? { ...x, customPages: v } : x))
                      );
                    }
                  }}
                  placeholder="Ex.: 1, 3-5, 10"
                  className="field-input w-full px-2.5 py-1.5 text-xs"
                />
              )}

              <div className="pt-2 border-t border-subtle flex items-center justify-between text-[11px] text-sub">
                <span>{items.length} elemento(s) adicionado(s)</span>
                {items.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setItems((prev) => prev.slice(0, -1))}
                      className="inline-flex items-center gap-1 text-muted hover:text-main cursor-pointer"
                    >
                      <Undo2 className="w-3 h-3" />
                      Desfazer
                    </button>
                    <button
                      type="button"
                      onClick={() => setItems([])}
                      className="inline-flex items-center gap-1 text-muted hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Limpar
                    </button>
                  </div>
                )}
              </div>

              {items.length > 0 && (
                <div className="max-h-28 overflow-y-auto space-y-1">
                  {items.map((it, idx) => (
                    <div
                      key={it.id}
                      onClick={() => {
                        setSelectedId(it.id);
                        jumpToPage(it.originPage);
                      }}
                      className={`px-2.5 py-1 rounded-lg flex items-center justify-between text-[11px] cursor-pointer ${
                        selectedItem?.id === it.id ? "option-card-active" : "surface-subtle"
                      }`}
                    >
                      <span className="truncate text-main">
                        #{idx + 1} {it.kind === "text" ? `"${it.text?.slice(0, 16)}"` : it.kind} •{" "}
                        {describeScope(it.scopeMode, it.originPage, totalPages, it.customPages)}
                      </span>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setItems((prev) => prev.filter((x) => x.id !== it.id));
                        }}
                        className="text-muted hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-2 border-t border-subtle flex flex-col gap-2">
                <button
                  type="button"
                  disabled={busy || items.length === 0}
                  onClick={() => handleSave(false)}
                  className="btn-primary w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs cursor-pointer"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  Salvar PDF editado
                </button>
                <button
                  type="button"
                  disabled={busy || items.length === 0}
                  onClick={() => handleSave(true)}
                  className="btn-secondary w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                  Salvar como...
                </button>
              </div>
            </div>
          </div>
        </div>
          )}
        </>
      )}
    </div>
  );
};
