import React, { useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  Bold,
  BringToFront,
  ChevronLeft,
  ChevronRight,
  Italic,
  Layers,
  Loader2,
  Move,
  Palette,
  RotateCw,
  SendToBack,
  Stamp,
  Type,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry } from "@/types/pandora";
import { api, extractErrorMessage } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { BatchProgressBar } from "@/components/SkeletonLoader";
import { base64ToUint8Array } from "@/utils/pdfPageScope";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface VisualWatermarkPdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

type WatermarkFontFamily = "helvetica" | "times" | "courier";
type WatermarkLayer = "behind" | "front";
type WatermarkScope = "all" | "current" | "odd" | "even" | "custom";

const PRESET_COLORS = [
  { hex: "#71717a", label: "Cinza corporativo" },
  { hex: "#111827", label: "Preto" },
  { hex: "#dc2626", label: "Vermelho confidencial" },
  { hex: "#1d4ed8", label: "Azul institucional" },
  { hex: "#15803d", label: "Verde" },
  { hex: "#ea580c", label: "Laranja Sun Fox" },
];

const FONT_FAMILIES: Array<{
  id: WatermarkFontFamily;
  label: string;
  previewCss: string;
}> = [
  { id: "helvetica", label: "Helvetica", previewCss: "'Helvetica Neue', Arial, sans-serif" },
  { id: "times", label: "Times Serif", previewCss: "Georgia, 'Times New Roman', serif" },
  { id: "courier", label: "Courier Mono", previewCss: "'Courier New', Consolas, monospace" },
];

function computeScopeExpr(
  scope: WatermarkScope,
  currentPage: number,
  totalPages: number,
  customExpr: string
): string | null {
  if (scope === "all") return null;
  if (scope === "current") return String(currentPage);
  if (scope === "odd") {
    const nums: number[] = [];
    for (let p = 1; p <= totalPages; p += 2) nums.push(p);
    return nums.join(",");
  }
  if (scope === "even") {
    const nums: number[] = [];
    for (let p = 2; p <= totalPages; p += 2) nums.push(p);
    return nums.length > 0 ? nums.join(",") : String(currentPage);
  }
  return customExpr.trim() || null;
}

function pageMatchesScope(
  pageNum: number,
  scope: WatermarkScope,
  originPage: number,
  customExpr: string
): boolean {
  if (scope === "all") return true;
  if (scope === "current") return pageNum === originPage;
  if (scope === "odd") return pageNum % 2 === 1;
  if (scope === "even") return pageNum % 2 === 0;
  const trimmed = customExpr.trim();
  if (!trimmed) return true;
  for (const part of trimmed.split(",")) {
    const seg = part.trim();
    if (!seg) continue;
    if (seg.includes("-")) {
      const [a, b] = seg.split("-").map((n) => parseInt(n.trim(), 10));
      if (!Number.isNaN(a) && !Number.isNaN(b) && pageNum >= Math.min(a, b) && pageNum <= Math.max(a, b)) {
        return true;
      }
    } else {
      const n = parseInt(seg, 10);
      if (!Number.isNaN(n) && n === pageNum) return true;
    }
  }
  return false;
}

/**
 * Interactive Real-Time PDF Watermark Studio:
 * - Instant 60fps live preview directly over the rendered PDF page
 * - Direct in-preview manipulation: drag to move, top circular handle to rotate,
 *   bottom-right Sun Fox semicircle grip to resize font size smoothly
 * - True layer control: "Atrás do conteúdo" (PDF Multiply blend mode keeping dark text crisp on top)
 *   vs "À frente do conteúdo" (Normal blend mode above everything)
 * - Free RGB color picker + corporate presets + PDF Base14 font families (Helvetica, Times, Courier) + Bold/Italic
 */
export const VisualWatermarkPdfWorkspace: React.FC<VisualWatermarkPdfWorkspaceProps> = ({
  files,
  onChangeFiles,
  onJobDone,
}) => {
  const { pushJobToast, pushToast } = useToasts();
  const activeFile = files[0] ?? null;

  // PDF viewer state
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [totalPages, setTotalPages] = useState(0);
  const [zoom, setZoom] = useState(1.0);
  const [pageImg, setPageImg] = useState<string | null>(null);
  const [pagePts, setPagePts] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [stageWidthPx, setStageWidthPx] = useState(640);
  const [loadingPage, setLoadingPage] = useState(false);

  // Real-time watermark properties
  const [text, setText] = useState("CONFIDENCIAL");
  const [opacity, setOpacity] = useState(0.24);
  const [angle, setAngle] = useState(-42);
  const [fontSize, setFontSize] = useState(52);
  const [xNorm, setXNorm] = useState(0.5);
  const [yNorm, setYNorm] = useState(0.5);
  const [colorHex, setColorHex] = useState("#71717a");
  const [fontFamily, setFontFamily] = useState<WatermarkFontFamily>("helvetica");
  const [bold, setBold] = useState(true);
  const [italic, setItalic] = useState(false);
  const [layer, setLayer] = useState<WatermarkLayer>("behind");
  const [scope, setScope] = useState<WatermarkScope>("all");
  const [customPages, setCustomPages] = useState("1");

  // Direct canvas manipulation state
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [interaction, setInteraction] = useState<
    | { mode: "move"; offsetX: number; offsetY: number }
    | { mode: "rotate"; centerClientX: number; centerClientY: number }
    | { mode: "resize"; startDist: number; startSize: number }
    | null
  >(null);

  // Job state
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Measure rendered stage width so live font size matches PDF points 1:1
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 40) setStageWidthPx(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pageImg, zoom]);

  // Load PDF once per selected file
  useEffect(() => {
    let cancelled = false;
    let loaded: pdfjsLib.PDFDocumentProxy | null = null;
    async function load() {
      if (!activeFile) {
        setPdfDoc(null);
        setPageImg(null);
        setTotalPages(0);
        return;
      }
      setLoadingPage(true);
      setError(null);
      setJob(null);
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

  // Render active PDF page crisply
  useEffect(() => {
    let cancelled = false;
    async function render() {
      if (!pdfDoc || totalPages === 0) return;
      setLoadingPage(true);
      try {
        const clamped = Math.max(1, Math.min(totalPages, pageNum));
        const page = await pdfDoc.getPage(clamped);
        if (cancelled) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        setPagePts({ width: baseVp.width, height: baseVp.height });
        const vp = page.getViewport({ scale: 1.35 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({
            canvasContext: ctx,
            viewport: vp,
            annotationMode: pdfjsLib.AnnotationMode.ENABLE,
          }).promise;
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

  // Direct pointer interaction handlers (move, rotate, resize in real time)
  const getStageNorm = (clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return { x: 0.5, y: 0.5 };
    const r = el.getBoundingClientRect();
    return {
      x: Math.max(0.02, Math.min(0.98, (clientX - r.left) / r.width)),
      y: Math.max(0.02, Math.min(0.98, (clientY - r.top) / r.height)),
    };
  };

  const handleStartMove = (ev: React.PointerEvent) => {
    if (ev.button !== 0 || !stageRef.current) return;
    ev.stopPropagation();
    stageRef.current.setPointerCapture(ev.pointerId);
    const pt = getStageNorm(ev.clientX, ev.clientY);
    setInteraction({
      mode: "move",
      offsetX: pt.x - xNorm,
      offsetY: pt.y - yNorm,
    });
  };

  const handleStartRotate = (ev: React.PointerEvent) => {
    if (ev.button !== 0 || !stageRef.current) return;
    ev.stopPropagation();
    stageRef.current.setPointerCapture(ev.pointerId);
    const r = stageRef.current.getBoundingClientRect();
    setInteraction({
      mode: "rotate",
      centerClientX: r.left + xNorm * r.width,
      centerClientY: r.top + yNorm * r.height,
    });
  };

  const handleStartResize = (ev: React.PointerEvent) => {
    if (ev.button !== 0 || !stageRef.current) return;
    ev.stopPropagation();
    stageRef.current.setPointerCapture(ev.pointerId);
    const r = stageRef.current.getBoundingClientRect();
    const cx = r.left + xNorm * r.width;
    const cy = r.top + yNorm * r.height;
    const startDist = Math.max(18, Math.hypot(ev.clientX - cx, ev.clientY - cy));
    setInteraction({
      mode: "resize",
      startDist,
      startSize: fontSize,
    });
  };

  const handleStagePointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!interaction || !stageRef.current) return;
    if (interaction.mode === "move") {
      const pt = getStageNorm(ev.clientX, ev.clientY);
      let nx = Math.max(0.04, Math.min(0.96, pt.x - interaction.offsetX));
      let ny = Math.max(0.04, Math.min(0.96, pt.y - interaction.offsetY));
      // Soft magnetic snap to exact center (50%) when close
      if (Math.abs(nx - 0.5) < 0.014) nx = 0.5;
      if (Math.abs(ny - 0.5) < 0.014) ny = 0.5;
      setXNorm(nx);
      setYNorm(ny);
    } else if (interaction.mode === "rotate") {
      const dx = ev.clientX - interaction.centerClientX;
      const dy = ev.clientY - interaction.centerClientY;
      // Top handle sits at -90° from +X axis, so add 90° to get CSS rotation angle
      let deg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI + 90);
      if (deg > 180) deg -= 360;
      if (deg < -180) deg += 360;
      // Soft snap to clean 45° increments if Shift is held
      if (ev.shiftKey) {
        deg = Math.round(deg / 15) * 15;
      }
      setAngle(deg);
    } else if (interaction.mode === "resize") {
      const r = stageRef.current.getBoundingClientRect();
      const cx = r.left + xNorm * r.width;
      const cy = r.top + yNorm * r.height;
      const curDist = Math.max(12, Math.hypot(ev.clientX - cx, ev.clientY - cy));
      const ratio = curDist / interaction.startDist;
      const nextSize = Math.round(Math.max(12, Math.min(180, interaction.startSize * ratio)));
      setFontSize(nextSize);
    }
  };

  const handleStagePointerUp = () => {
    if (interaction) setInteraction(null);
  };

  const handleApply = async () => {
    if (!activeFile || !text.trim()) return;
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const pagesExpr = computeScopeExpr(scope, pageNum, totalPages, customPages);
      const res = await api.pdfStamp(activeFile.path, {
        watermark_text: text.trim(),
        watermark_opacity: opacity,
        watermark_angle: angle,
        watermark_size: fontSize,
        watermark_x_norm: xNorm,
        watermark_y_norm: yNorm,
        watermark_color_hex: colorHex,
        watermark_font_family: fontFamily,
        watermark_bold: bold,
        watermark_italic: italic,
        watermark_layer: layer,
        watermark_pages: pagesExpr,
        add_page_numbers: false,
        page_number_format: null,
        bates_prefix: null,
        bates_start: null,
        bates_digits: null,
        output_path: null,
      });
      setJob(res);
      pushJobToast(res);
      onJobDone();
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro ao aplicar marca d'água", subtitle: msg });
    } finally {
      setBusy(false);
    }
  };

  const activeFontCss = useMemo(
    () => FONT_FAMILIES.find((f) => f.id === fontFamily)?.previewCss ?? FONT_FAMILIES[0].previewCss,
    [fontFamily]
  );

  // Convert PDF points -> live rendered CSS pixels for exact 1:1 WYSIWYG scale!
  const previewFontPx = Math.max(10, (fontSize / Math.max(200, pagePts.width)) * stageWidthPx);
  const showWatermarkOnThisPage = pageMatchesScope(pageNum, scope, pageNum, customPages);
  const snappedCenterX = interaction?.mode === "move" && Math.abs(xNorm - 0.5) < 0.002;
  const snappedCenterY = interaction?.mode === "move" && Math.abs(yNorm - 0.5) < 0.002;

  return (
    <div className="space-y-4">
      {busy && (
        <BatchProgressBar
          label="Aplicando marca d'água no PDF..."
          current={1}
          total={1}
          indeterminate
        />
      )}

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
            title="Selecionar PDF para aplicar marca d'água"
            subtitle="Edite posição, ângulo, tamanho, cor, fonte e camada (atrás ou à frente do texto) em tempo real"
            files={files}
            onChange={onChangeFiles}
            multiple={false}
            showPreview={false}
            filters={[{ name: "PDF", extensions: ["pdf"] }]}
          />

          {activeFile && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* ==================== LEFT: REAL-TIME INTERACTIVE PDF PREVIEW ==================== */}
              <div className="lg:col-span-8 surface-card rounded-2xl overflow-hidden">
                <div className="px-4 py-2.5 border-b border-subtle surface-subtle flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={pageNum <= 1}
                      onClick={() => jumpToPage(pageNum - 1)}
                      className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
                      title="Página anterior"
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
                      className="flex items-center gap-1 text-xs"
                    >
                      <span className="text-muted">Página</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={pageInput}
                        onChange={(e) => setPageInput(e.target.value)}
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
                      title="Próxima página"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <span className="text-[11px] font-medium text-[var(--accent-text)]">
                    Arraste para mover • Alça superior gira • Semicírculo redimensiona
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

                {/* Live Interactive Page Stage */}
                <div className="p-4 pb-8 bg-zinc-200/70 dark:bg-[#0b0b10] h-[78vh] min-h-[700px] max-h-[960px] overflow-auto flex justify-center items-start">
                  {loadingPage && !pageImg ? (
                    <div className="py-24 flex items-center gap-2 text-xs text-sub">
                      <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-icon)]" />
                      Renderizando página do PDF...
                    </div>
                  ) : (
                    pageImg && (
                      <div
                        ref={stageRef}
                        onPointerMove={handleStagePointerMove}
                        onPointerUp={handleStagePointerUp}
                        onPointerCancel={handleStagePointerUp}
                        style={{
                          width: `${Math.round(zoom * 100)}%`,
                          maxWidth: `${Math.round(zoom * 780)}px`,
                        }}
                        className="relative h-fit self-start bg-white rounded-md shadow-lg border border-black/15 select-none touch-none shrink-0 overflow-hidden"
                      >
                        <img
                          src={pageImg}
                          alt={`Página ${pageNum}`}
                          draggable={false}
                          className="w-full h-auto block pointer-events-none rounded-md"
                        />

                        {/* Magnetic Center Alignment Guides when dragging near center */}
                        {snappedCenterX && (
                          <div className="absolute inset-y-0 left-1/2 w-px bg-orange-500/60 pointer-events-none" />
                        )}
                        {snappedCenterY && (
                          <div className="absolute inset-x-0 top-1/2 h-px bg-orange-500/60 pointer-events-none" />
                        )}

                        {/* Real-Time Interactive Watermark Element */}
                        {text.trim() && showWatermarkOnThisPage && (
                          <div
                            onPointerDown={handleStartMove}
                            style={{
                              left: `${xNorm * 100}%`,
                              top: `${yNorm * 100}%`,
                              transform: `translate(-50%, -50%) rotate(${angle}deg)`,
                              mixBlendMode: layer === "behind" ? "multiply" : "normal",
                            }}
                            title="Arraste para mover a marca d'água"
                            className={`absolute px-4 py-2 rounded-lg border border-dashed border-orange-500/70 hover:border-orange-500 group transition-colors ${
                              interaction?.mode === "move" ? "cursor-grabbing" : "cursor-grab"
                            }`}
                          >
                            {/* Watermark Text with exact WYSIWYG font, color, opacity & blend mode */}
                            <div
                              style={{
                                color: colorHex,
                                opacity,
                                fontSize: `${previewFontPx}px`,
                                fontFamily: activeFontCss,
                                fontWeight: bold ? 700 : 400,
                                fontStyle: italic ? "italic" : "normal",
                                lineHeight: 1.18,
                                whiteSpace: "pre",
                                textAlign: "center",
                              }}
                              className="pointer-events-none select-none"
                            >
                              {text}
                            </div>

                            {/* Top Rotation Stem + Circular Handle */}
                            <div className="absolute -top-9 left-1/2 -translate-x-1/2 flex flex-col items-center">
                              <button
                                type="button"
                                onPointerDown={handleStartRotate}
                                title={`Girar marca d'água (${angle}° • Segure Shift p/ 15°)`}
                                className="w-6 h-6 rounded-full sunfox-gradient text-white shadow-md flex items-center justify-center cursor-grab active:cursor-grabbing hover:scale-110 transition-transform"
                              >
                                <RotateCw className="w-3 h-3" />
                              </button>
                              <div className="w-px h-3 bg-orange-500/80 pointer-events-none" />
                            </div>

                            {/* Live telemetry badge when rotating/resizing/moving */}
                            {interaction && (
                              <span
                                style={{ transform: `rotate(${-angle}deg)` }}
                                className="absolute -bottom-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-zinc-900/90 text-white text-[10px] font-semibold whitespace-nowrap pointer-events-none tabular-nums"
                              >
                                {interaction.mode === "rotate"
                                  ? `${angle}°`
                                  : interaction.mode === "resize"
                                  ? `${fontSize} pt`
                                  : `${Math.round(xNorm * 100)}% × ${Math.round(yNorm * 100)}%`}
                              </span>
                            )}

                            {/* Bottom-Right Sun Fox Semicircle Resize Grip (consistent with Edit PDF!) */}
                            <button
                              type="button"
                              onPointerDown={handleStartResize}
                              title={`Arraste para aumentar ou diminuir o tamanho (${fontSize} pt)`}
                              className="absolute -bottom-2 -right-2 w-5 h-5 flex items-center justify-center cursor-nwse-resize group/grip"
                            >
                              <span className="w-4 h-2.5 rounded-b-full -rotate-45 sunfox-gradient border-[1.5px] border-white shadow-md group-hover/grip:scale-115 transition-transform" />
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  )}
                </div>
              </div>

              {/* ==================== RIGHT: REAL-TIME WATERMARK CONTROLS ==================== */}
              <div className="lg:col-span-4 space-y-3.5">
                {/* 1. Text & Layer Card */}
                <div className="surface-card rounded-2xl p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-main">
                      <Type className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                      Texto da marca d'água
                    </span>
                    <span className="text-[10px] text-muted">Tempo real</span>
                  </div>

                  <textarea
                    rows={2}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="Ex.: CONFIDENCIAL&#10;PREFEITURA MUNICIPAL"
                    className="field-input w-full px-3 py-2 text-xs resize-none"
                  />

                  {/* Layer Control: Behind PDF Content vs In Front of Content */}
                  <div className="space-y-1.5 pt-1 border-t border-subtle">
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
                      <Layers className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                      Camada da marca d'água
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setLayer("behind")}
                        className={`inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl text-[11px] cursor-pointer transition ${
                          layer === "behind" ? "tab-btn-active" : "tab-btn"
                        }`}
                      >
                        <SendToBack className="w-3.5 h-3.5 shrink-0" />
                        Atrás do texto
                      </button>
                      <button
                        type="button"
                        onClick={() => setLayer("front")}
                        className={`inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl text-[11px] cursor-pointer transition ${
                          layer === "front" ? "tab-btn-active" : "tab-btn"
                        }`}
                      >
                        <BringToFront className="w-3.5 h-3.5 shrink-0" />
                        À frente de tudo
                      </button>
                    </div>
                  </div>
                </div>

                {/* 2. Font Style & Color Card */}
                <div className="surface-card rounded-2xl p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-main">
                      <Palette className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                      Estilo da fonte e cor
                    </span>
                  </div>

                  {/* Font family selector */}
                  <div className="grid grid-cols-3 gap-1">
                    {FONT_FAMILIES.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setFontFamily(f.id)}
                        style={{ fontFamily: f.previewCss }}
                        className={`py-1.5 px-2 rounded-lg text-[11px] cursor-pointer transition truncate ${
                          fontFamily === f.id ? "tab-btn-active" : "tab-btn"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  {/* Bold / Italic toggles */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setBold((v) => !v)}
                      className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11px] cursor-pointer transition ${
                        bold ? "tab-btn-active" : "tab-btn"
                      }`}
                    >
                      <Bold className="w-3.5 h-3.5" />
                      Negrito
                    </button>
                    <button
                      type="button"
                      onClick={() => setItalic((v) => !v)}
                      className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11px] cursor-pointer transition ${
                        italic ? "tab-btn-active" : "tab-btn"
                      }`}
                    >
                      <Italic className="w-3.5 h-3.5" />
                      Itálico
                    </button>
                  </div>

                  {/* Color swatches + Custom Color Picker */}
                  <div className="space-y-1.5 pt-1 border-t border-subtle">
                    <div className="flex items-center justify-between text-[11px] text-muted">
                      <span>Cor da fonte</span>
                      <span className="font-mono uppercase text-[10px] text-sub">{colorHex}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {PRESET_COLORS.map((c) => (
                        <button
                          key={c.hex}
                          type="button"
                          onClick={() => setColorHex(c.hex)}
                          title={c.label}
                          style={{ backgroundColor: c.hex }}
                          className={`w-6 h-6 rounded-full cursor-pointer transition ${
                            colorHex.toLowerCase() === c.hex.toLowerCase()
                              ? "ring-2 ring-offset-2 ring-orange-500 scale-110"
                              : "border border-black/15 hover:scale-105"
                          }`}
                        />
                      ))}
                      <label
                        title="Escolher qualquer cor personalizada"
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg surface-subtle border border-subtle text-[10px] text-sub hover:text-main cursor-pointer"
                      >
                        <input
                          type="color"
                          value={colorHex}
                          onChange={(e) => setColorHex(e.target.value)}
                          className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer p-0"
                        />
                        Outra cor
                      </label>
                    </div>
                  </div>
                </div>

                {/* 3. Size, Opacity, Rotation & Quick Position Card */}
                <div className="surface-card rounded-2xl p-4 space-y-3 text-xs">
                  {/* Opacity */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-muted">Opacidade</span>
                      <span className="font-semibold text-main tabular-nums">
                        {Math.round(opacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.05"
                      max="1"
                      step="0.01"
                      value={opacity}
                      onChange={(e) => setOpacity(parseFloat(e.target.value))}
                      className="w-full accent-orange-500"
                    />
                  </div>

                  {/* Font size */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-muted">Tamanho da fonte</span>
                      <span className="font-semibold text-main tabular-nums">{fontSize} pt</span>
                    </div>
                    <input
                      type="range"
                      min="12"
                      max="180"
                      step="1"
                      value={fontSize}
                      onChange={(e) => setFontSize(parseInt(e.target.value, 10))}
                      className="w-full accent-orange-500"
                    />
                  </div>

                  {/* Angle */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-muted">Rotação</span>
                      <span className="font-semibold text-main tabular-nums">{angle}°</span>
                    </div>
                    <input
                      type="range"
                      min="-180"
                      max="180"
                      step="1"
                      value={angle}
                      onChange={(e) => setAngle(parseInt(e.target.value, 10))}
                      className="w-full accent-orange-500"
                    />
                    <div className="flex items-center gap-1">
                      {[-45, 0, 45, 90].map((deg) => (
                        <button
                          key={deg}
                          type="button"
                          onClick={() => setAngle(deg)}
                          className={`flex-1 py-1 rounded-lg text-[10px] tabular-nums cursor-pointer ${
                            angle === deg ? "tab-btn-active" : "tab-btn"
                          }`}
                        >
                          {deg}°
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Quick 9-point alignment + center button */}
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-subtle">
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                      <Move className="w-3 h-3" />
                      Posição rápida
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setXNorm(0.5);
                        setYNorm(0.5);
                      }}
                      className="btn-secondary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
                    >
                      Centralizar
                    </button>
                  </div>
                </div>

                {/* 4. Page Scope & Apply Button */}
                <div className="surface-card rounded-2xl p-4 space-y-3 text-xs">
                  <div className="text-[11px] font-semibold text-main">Aplicar nas páginas</div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ["all", "Todas"],
                        ["current", `Somente pág. ${pageNum}`],
                        ["odd", "Ímpares"],
                        ["even", "Pares"],
                        ["custom", "Específicas"],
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
                  </div>
                  {scope === "custom" && (
                    <input
                      type="text"
                      value={customPages}
                      onChange={(e) => setCustomPages(e.target.value)}
                      placeholder="Ex.: 1, 3-5, 7"
                      className="field-input w-full px-3 py-1.5 text-xs"
                    />
                  )}

                  <button
                    type="button"
                    disabled={busy || !text.trim()}
                    onClick={handleApply}
                    className="btn-primary w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs cursor-pointer"
                  >
                    {busy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Stamp className="w-4 h-4" />
                    )}
                    Aplicar marca d'água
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
