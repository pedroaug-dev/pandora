import React, { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  Bold,
  BringToFront,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  Layers,
  Loader2,
  Move,
  Palette,
  Pipette,
  Plus,
  RotateCw,
  SendToBack,
  Stamp,
  Trash2,
  Type,
  X,
} from "lucide-react";
import type { FileEntryInfo, JobTelemetry, PdfWatermarkItem } from "@/types/pandora";
import { api, extractErrorMessage, pickFiles } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { PandoraSelect } from "@/components/PandoraSelect";
import {
  PdfImageLoupeLens,
  PdfZoomLoupeControls,
  type ImageLoupePoint,
} from "@/components/PdfZoomLoupe";
import { BatchProgressBar } from "@/components/SkeletonLoader";
import { base64ToUint8Array } from "@/utils/pdfPageScope";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface VisualWatermarkPdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

type WatermarkLayer = "behind" | "front";
type WatermarkScope = "all" | "current" | "odd" | "even" | "custom";

interface WatermarkElement {
  id: string;
  kind: "text" | "image";
  // Text properties
  text: string;
  fontFamily: string;
  fontSize: number; // PDF points (12..180)
  bold: boolean;
  italic: boolean;
  colorHex: string;
  // Image properties
  imageDataUrl?: string;
  imageName?: string;
  imageAspect?: number; // naturalWidth / naturalHeight
  imageWidthNorm?: number; // 0.08..0.95 of page width
  // Shared layout & layer properties
  xNorm: number; // center X (0..1)
  yNorm: number; // center Y (0..1)
  angle: number; // CSS clockwise degrees (-180..180)
  opacity: number; // 0.05..1.0
  layer: WatermarkLayer;
  // Per-element page scope
  scope: WatermarkScope;
  originPage: number;
  customPages: string;
}

const PRESET_COLORS = [
  { hex: "#71717a", label: "Cinza corporativo" },
  { hex: "#111827", label: "Preto" },
  { hex: "#dc2626", label: "Vermelho confidencial" },
  { hex: "#1d4ed8", label: "Azul institucional" },
  { hex: "#15803d", label: "Verde" },
  { hex: "#ea580c", label: "Laranja Pandora" },
];

/** Top 10 most widely used corporate & editorial fonts on Windows/Office. */
const TOP_10_FONTS: Array<{ id: string; label: string; css: string }> = [
  { id: "Arial", label: "Arial", css: "Arial, 'Helvetica Neue', sans-serif" },
  { id: "Calibri", label: "Calibri", css: "Calibri, 'Segoe UI', Arial, sans-serif" },
  { id: "Segoe UI", label: "Segoe UI", css: "'Segoe UI', Tahoma, sans-serif" },
  { id: "Times New Roman", label: "Times New Roman", css: "'Times New Roman', Times, serif" },
  { id: "Georgia", label: "Georgia", css: "Georgia, 'Times New Roman', serif" },
  { id: "Verdana", label: "Verdana", css: "Verdana, Geneva, sans-serif" },
  { id: "Tahoma", label: "Tahoma", css: "Tahoma, Geneva, sans-serif" },
  { id: "Trebuchet MS", label: "Trebuchet MS", css: "'Trebuchet MS', Helvetica, sans-serif" },
  { id: "Garamond", label: "Garamond", css: "Garamond, 'Times New Roman', serif" },
  { id: "Courier New", label: "Courier New", css: "'Courier New', Consolas, monospace" },
];

function getFontCss(fontId: string): string {
  return TOP_10_FONTS.find((f) => f.id === fontId)?.css ?? TOP_10_FONTS[0].css;
}

function makeDefaultTextItem(originPage: number, offsetIndex = 0): WatermarkElement {
  const shift = (offsetIndex % 4) * 0.05;
  return {
    id: `wm_txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "text",
    text: offsetIndex === 0 ? "CONFIDENCIAL" : `MARCA D'ÁGUA ${offsetIndex + 1}`,
    fontFamily: "Arial",
    fontSize: 52,
    bold: true,
    italic: false,
    colorHex: "#71717a",
    xNorm: Math.min(0.8, 0.5 + shift),
    yNorm: Math.min(0.8, 0.5 + shift),
    angle: -42,
    opacity: 0.24,
    layer: "behind",
    scope: "all",
    originPage,
    customPages: String(originPage),
  };
}

function computeScopeExpr(
  scope: WatermarkScope,
  originPage: number,
  totalPages: number,
  customExpr: string
): string | null {
  if (scope === "all") return null;
  if (scope === "current") return String(Math.max(1, Math.min(totalPages || 1, originPage)));
  if (scope === "odd") {
    const nums: number[] = [];
    for (let p = 1; p <= totalPages; p += 2) nums.push(p);
    return nums.join(",");
  }
  if (scope === "even") {
    const nums: number[] = [];
    for (let p = 2; p <= totalPages; p += 2) nums.push(p);
    return nums.length > 0 ? nums.join(",") : String(originPage);
  }
  return customExpr.trim() || null;
}

function describeWatermarkScope(item: WatermarkElement): string {
  switch (item.scope) {
    case "all":
      return "Todas as págs.";
    case "current":
      return `Somente pág. ${item.originPage}`;
    case "odd":
      return "Páginas ímpares";
    case "even":
      return "Páginas pares";
    case "custom":
      return item.customPages.trim() ? `Págs. ${item.customPages.trim()}` : "Todas as págs.";
  }
}

function pageMatchesScope(pageNum: number, item: WatermarkElement): boolean {
  if (item.scope === "all") return true;
  if (item.scope === "current") return pageNum === item.originPage;
  if (item.scope === "odd") return pageNum % 2 === 1;
  if (item.scope === "even") return pageNum % 2 === 0;
  const trimmed = item.customPages.trim();
  if (!trimmed) return true;
  for (const part of trimmed.split(",")) {
    const seg = part.trim();
    if (!seg) continue;
    if (seg.includes("-")) {
      const [a, b] = seg.split("-").map((n) => parseInt(n.trim(), 10));
      if (
        !Number.isNaN(a) &&
        !Number.isNaN(b) &&
        pageNum >= Math.min(a, b) &&
        pageNum <= Math.max(a, b)
      ) {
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
 * Renders a text watermark box at crisp Hi-DPI (4x / ~300 DPI) onto a transparent PNG
 * using the exact Windows font family, weight, italic style, and RGB color so all 10 fonts
 * render identically across Adobe Acrobat, Chrome, Edge, mobile, and offline viewers!
 */
function renderTextWatermarkToPng(
  item: WatermarkElement,
  pagePts: { width: number; height: number }
): { pngDataUrl: string; wNorm: number; hNorm: number } | null {
  const lines = item.text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;

  const fontCss = getFontCss(item.fontFamily);
  const weight = item.bold ? "700" : "400";
  const style = item.italic ? "italic" : "normal";
  const fsize = Math.max(12, Math.min(180, item.fontSize));
  const lineH = fsize * 1.18;

  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) return null;
  mctx.font = `${style} ${weight} ${fsize}px ${fontCss}`;

  let maxLineW = 20;
  for (const l of lines) {
    maxLineW = Math.max(maxLineW, mctx.measureText(l).width);
  }

  const padX = Math.max(8, fsize * 0.24);
  const padY = Math.max(6, fsize * 0.22);
  const boxWPt = maxLineW + padX * 2;
  const boxHPt = lines.length * lineH + padY * 2;

  // Render at 4x scale (clamped to max 2200px dimension) for ultra-crisp print quality
  const scale = Math.min(4, 2200 / Math.max(1, boxWPt, boxHPt));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(16, Math.ceil(boxWPt * scale));
  canvas.height = Math.max(16, Math.ceil(boxHPt * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.font = `${style} ${weight} ${fsize}px ${fontCss}`;
  ctx.fillStyle = item.colorHex;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const cx = boxWPt / 2;
  for (let i = 0; i < lines.length; i++) {
    const cy = padY + i * lineH + lineH / 2;
    ctx.fillText(lines[i], cx, cy);
  }

  return {
    pngDataUrl: canvas.toDataURL("image/png"),
    wNorm: boxWPt / Math.max(200, pagePts.width),
    hNorm: boxHPt / Math.max(200, pagePts.height),
  };
}

/**
 * Real-Time Multi-Watermark Studio (Text + Image):
 * - Add/remove unlimited Text and Image watermarks (logos, emblems, stamps)
 * - Per-watermark page scope OR optional global "Usar as mesmas páginas para todas" sync
 * - Top 10 most-used Windows/Office fonts rendered with 100% fidelity in the final PDF
 * - Direct in-preview manipulation: drag to move, top circular handle to rotate,
 *   bottom-right Pandora semicircle grip to resize proportionally in real time
 * - True layer control per element: "Atrás do texto" (Multiply) vs "À frente de tudo" (Normal)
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
  const [loupeEnabled, setLoupeEnabled] = useState(false);
  const [loupePoint, setLoupePoint] = useState<ImageLoupePoint | null>(null);
  const [pageImg, setPageImg] = useState<string | null>(null);
  const [pagePts, setPagePts] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [stageWidthPx, setStageWidthPx] = useState(640);
  const [loadingPage, setLoadingPage] = useState(false);

  // Multi-watermark items + selection + optional global page-scope sync
  const [items, setItems] = useState<WatermarkElement[]>(() => [makeDefaultTextItem(1, 0)]);
  const [selectedId, setSelectedId] = useState<string>(() => items[0]?.id ?? "");
  const [syncPagesAll, setSyncPagesAll] = useState(false);

  // Direct canvas manipulation state
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [interaction, setInteraction] = useState<
    | { id: string; mode: "move"; offsetX: number; offsetY: number }
    | { id: string; mode: "rotate"; centerClientX: number; centerClientY: number }
    | { id: string; mode: "resize"; startDist: number; startSize: number }
    | null
  >(null);

  // Job state
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedItem = items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  // Measure rendered stage width so live font sizes match PDF points 1:1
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
        const vp = page.getViewport({ scale: 2.0 });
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

  const updateItem = (id: string, patch: Partial<WatermarkElement>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const updateScopeForTarget = (
    targetId: string,
    patch: Partial<Pick<WatermarkElement, "scope" | "originPage" | "customPages">>
  ) => {
    setItems((prev) =>
      prev.map((it) => (syncPagesAll || it.id === targetId ? { ...it, ...patch } : it))
    );
  };

  const handleToggleSyncPages = (checked: boolean) => {
    setSyncPagesAll(checked);
    if (checked && selectedItem) {
      setItems((prev) =>
        prev.map((it) => ({
          ...it,
          scope: selectedItem.scope,
          originPage: selectedItem.originPage,
          customPages: selectedItem.customPages,
        }))
      );
    }
  };

  const handleAddTextBox = () => {
    const next = makeDefaultTextItem(pageNum, items.length);
    if (syncPagesAll && selectedItem) {
      next.scope = selectedItem.scope;
      next.originPage = selectedItem.originPage;
      next.customPages = selectedItem.customPages;
    }
    setItems((prev) => [...prev, next]);
    setSelectedId(next.id);
  };

  const handleAddImageWatermark = async () => {
    const picked = await pickFiles({
      multiple: false,
      title: "Selecionar imagem para marca d'água (PNG / JPG / WebP)",
      filters: [{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (!picked[0]) return;
    try {
      const b64 = await api.readFileBase64(picked[0]);
      const lower = picked[0].toLowerCase();
      const mime = lower.endsWith(".png")
        ? "image/png"
        : lower.endsWith(".webp")
        ? "image/webp"
        : "image/jpeg";
      const dataUrl = `data:${mime};base64,${b64}`;

      const dims = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () =>
          resolve({
            w: Math.max(1, img.naturalWidth || 300),
            h: Math.max(1, img.naturalHeight || 300),
          });
        img.onerror = () => resolve({ w: 300, h: 300 });
        img.src = dataUrl;
      });

      const fileName = picked[0].split(/[\\/]/).pop() ?? "Imagem";
      const next: WatermarkElement = {
        id: `wm_img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "image",
        text: "",
        fontFamily: "Arial",
        fontSize: 48,
        bold: true,
        italic: false,
        colorHex: "#71717a",
        imageDataUrl: dataUrl,
        imageName: fileName,
        imageAspect: dims.w / dims.h,
        imageWidthNorm: 0.34,
        xNorm: 0.5,
        yNorm: 0.5,
        angle: 0,
        opacity: 0.28,
        layer: "behind",
        scope: syncPagesAll && selectedItem ? selectedItem.scope : "all",
        originPage: syncPagesAll && selectedItem ? selectedItem.originPage : pageNum,
        customPages: syncPagesAll && selectedItem ? selectedItem.customPages : String(pageNum),
      };
      setItems((prev) => [...prev, next]);
      setSelectedId(next.id);
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  const handleRemoveItem = (id: string) => {
    setItems((prev) => {
      const next = prev.filter((it) => it.id !== id);
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? "");
      }
      return next;
    });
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

  const handleStartMove = (ev: React.PointerEvent, item: WatermarkElement) => {
    if (ev.button !== 0 || !stageRef.current) return;
    ev.stopPropagation();
    setSelectedId(item.id);
    stageRef.current.setPointerCapture(ev.pointerId);
    const pt = getStageNorm(ev.clientX, ev.clientY);
    setInteraction({
      id: item.id,
      mode: "move",
      offsetX: pt.x - item.xNorm,
      offsetY: pt.y - item.yNorm,
    });
  };

  const handleStartRotate = (ev: React.PointerEvent, item: WatermarkElement) => {
    if (ev.button !== 0 || !stageRef.current) return;
    ev.stopPropagation();
    setSelectedId(item.id);
    stageRef.current.setPointerCapture(ev.pointerId);
    const r = stageRef.current.getBoundingClientRect();
    setInteraction({
      id: item.id,
      mode: "rotate",
      centerClientX: r.left + item.xNorm * r.width,
      centerClientY: r.top + item.yNorm * r.height,
    });
  };

  const handleStartResize = (ev: React.PointerEvent, item: WatermarkElement) => {
    if (ev.button !== 0 || !stageRef.current) return;
    ev.stopPropagation();
    setSelectedId(item.id);
    stageRef.current.setPointerCapture(ev.pointerId);
    const r = stageRef.current.getBoundingClientRect();
    const cx = r.left + item.xNorm * r.width;
    const cy = r.top + item.yNorm * r.height;
    const startDist = Math.max(18, Math.hypot(ev.clientX - cx, ev.clientY - cy));
    setInteraction({
      id: item.id,
      mode: "resize",
      startDist,
      startSize: item.kind === "text" ? item.fontSize : item.imageWidthNorm ?? 0.34,
    });
  };

  const handleStagePointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!interaction || !stageRef.current) return;
    const target = items.find((i) => i.id === interaction.id);
    if (!target) return;

    if (interaction.mode === "move") {
      const pt = getStageNorm(ev.clientX, ev.clientY);
      let nx = Math.max(0.04, Math.min(0.96, pt.x - interaction.offsetX));
      let ny = Math.max(0.04, Math.min(0.96, pt.y - interaction.offsetY));
      if (Math.abs(nx - 0.5) < 0.014) nx = 0.5;
      if (Math.abs(ny - 0.5) < 0.014) ny = 0.5;
      updateItem(target.id, { xNorm: nx, yNorm: ny });
    } else if (interaction.mode === "rotate") {
      const dx = ev.clientX - interaction.centerClientX;
      const dy = ev.clientY - interaction.centerClientY;
      let deg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI + 90);
      if (deg > 180) deg -= 360;
      if (deg < -180) deg += 360;
      if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
      updateItem(target.id, { angle: deg });
    } else if (interaction.mode === "resize") {
      const r = stageRef.current.getBoundingClientRect();
      const cx = r.left + target.xNorm * r.width;
      const cy = r.top + target.yNorm * r.height;
      const curDist = Math.max(12, Math.hypot(ev.clientX - cx, ev.clientY - cy));
      const ratio = curDist / interaction.startDist;
      if (target.kind === "text") {
        const nextSize = Math.round(Math.max(12, Math.min(180, interaction.startSize * ratio)));
        updateItem(target.id, { fontSize: nextSize });
      } else {
        const nextW = Math.max(0.08, Math.min(0.95, interaction.startSize * ratio));
        updateItem(target.id, { imageWidthNorm: nextW });
      }
    }
  };

  const handleStagePointerUp = () => {
    if (interaction) setInteraction(null);
  };

  const handleApply = async () => {
    if (!activeFile || items.length === 0) return;
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const payloadItems: PdfWatermarkItem[] = [];
      for (const item of items) {
        const pagesExpr = computeScopeExpr(
          item.scope,
          item.originPage,
          totalPages,
          item.customPages
        );
        if (item.kind === "text") {
          const rendered = renderTextWatermarkToPng(item, pagePts);
          if (!rendered) continue;
          payloadItems.push({
            image_base64: rendered.pngDataUrl,
            x_norm: item.xNorm,
            y_norm: item.yNorm,
            w_norm: rendered.wNorm,
            h_norm: rendered.hNorm,
            angle_deg: item.angle,
            opacity: item.opacity,
            layer: item.layer,
            pages: pagesExpr,
          });
        } else if (item.imageDataUrl) {
          const wNorm = Math.max(0.06, Math.min(0.98, item.imageWidthNorm ?? 0.34));
          const aspect = Math.max(0.1, item.imageAspect ?? 1);
          const ptW = wNorm * Math.max(200, pagePts.width);
          const ptH = ptW / aspect;
          const hNorm = ptH / Math.max(200, pagePts.height);
          payloadItems.push({
            image_base64: item.imageDataUrl,
            x_norm: item.xNorm,
            y_norm: item.yNorm,
            w_norm: wNorm,
            h_norm: hNorm,
            angle_deg: item.angle,
            opacity: item.opacity,
            layer: item.layer,
            pages: pagesExpr,
          });
        }
      }

      if (payloadItems.length === 0) {
        setError("Adicione ao menos uma marca d'água com texto ou imagem válida.");
        setBusy(false);
        return;
      }

      const res = await api.pdfStamp(activeFile.path, {
        watermark_text: null,
        watermark_opacity: 0.25,
        watermark_angle: 0,
        watermark_size: 48,
        watermark_items: payloadItems,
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

  const visibleItems = items.filter((it) => pageMatchesScope(pageNum, it));
  const activeInteractionItem = interaction
    ? items.find((i) => i.id === interaction.id) ?? null
    : null;
  const snappedCenterX =
    interaction?.mode === "move" &&
    activeInteractionItem !== null &&
    Math.abs(activeInteractionItem.xNorm - 0.5) < 0.002;
  const snappedCenterY =
    interaction?.mode === "move" &&
    activeInteractionItem !== null &&
    Math.abs(activeInteractionItem.yNorm - 0.5) < 0.002;

  const hasValidPayload = items.some(
    (it) => (it.kind === "text" && it.text.trim().length > 0) || (it.kind === "image" && Boolean(it.imageDataUrl))
  );

  return (
    <div className="space-y-4">
      {busy && (
        <BatchProgressBar
          label="Aplicando marcas d'água no PDF..."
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
            subtitle="Adicione textos (10 fontes principais) ou imagens (logotipo/carimbo), edite posição, rotação, tamanho, camada e páginas em tempo real"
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
                    Clique p/ selecionar • Arraste p/ mover • Topo gira • Semicírculo redimensiona
                  </span>

                  <PdfZoomLoupeControls
                    zoom={zoom}
                    onChangeZoom={setZoom}
                    loupeEnabled={loupeEnabled}
                    onToggleLoupe={() => {
                      setLoupeEnabled((v) => !v);
                      setLoupePoint(null);
                    }}
                  />
                </div>

                {/* Live Interactive Page Stage */}
                <div className="p-4 pb-8 bg-zinc-200/70 dark:bg-[#0b0b10] h-[78vh] min-h-[700px] max-h-[960px] overflow-auto flex items-start">
                  {loadingPage && !pageImg ? (
                    <div className="py-24 flex items-center gap-2 text-xs text-sub mx-auto">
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
                        onMouseMove={(ev) => {
                          if (!loupeEnabled || !stageRef.current) return;
                          const r = stageRef.current.getBoundingClientRect();
                          setLoupePoint({
                            x: ev.clientX - r.left,
                            y: ev.clientY - r.top,
                            cx: r.width / 2,
                            cy: r.height / 2,
                            baseW: r.width,
                            baseH: r.height,
                          });
                        }}
                        onMouseLeave={() => setLoupePoint(null)}
                        style={{
                          width: `${Math.round(zoom * 100)}%`,
                          maxWidth: `${Math.round(zoom * 780)}px`,
                        }}
                        className={`relative h-fit self-start mx-auto bg-white rounded-md shadow-lg border border-black/15 select-none touch-none shrink-0 overflow-hidden ${
                          loupeEnabled ? "cursor-zoom-in" : ""
                        }`}
                      >
                        <img
                          src={pageImg}
                          alt={`Página ${pageNum}`}
                          draggable={false}
                          className="w-full h-auto block pointer-events-none rounded-md"
                        />
                        {loupeEnabled && (
                          <PdfImageLoupeLens src={pageImg} point={loupePoint} />
                        )}

                        {/* Magnetic Center Alignment Guides */}
                        {snappedCenterX && (
                          <div className="absolute inset-y-0 left-1/2 w-px bg-blue-600/60 pointer-events-none" />
                        )}
                        {snappedCenterY && (
                          <div className="absolute inset-x-0 top-1/2 h-px bg-blue-600/60 pointer-events-none" />
                        )}

                        {/* Render Every Watermark Element Active on This Page */}
                        {visibleItems.map((item) => {
                          const isSel = item.id === selectedItem?.id;
                          const isThisInteracting = interaction?.id === item.id;
                          const previewFontPx = Math.max(
                            10,
                            (item.fontSize / Math.max(200, pagePts.width)) * stageWidthPx
                          );
                          const imgWidthPx =
                            item.kind === "image"
                              ? Math.max(32, (item.imageWidthNorm ?? 0.34) * stageWidthPx)
                              : undefined;

                          if (item.kind === "text" && !item.text.trim()) return null;
                          if (item.kind === "image" && !item.imageDataUrl) return null;

                          return (
                            <div
                              key={item.id}
                              onPointerDown={(ev) => handleStartMove(ev, item)}
                              style={{
                                left: `${item.xNorm * 100}%`,
                                top: `${item.yNorm * 100}%`,
                                width: item.kind === "image" ? `${imgWidthPx}px` : "max-content",
                                maxWidth: "none",
                                boxSizing: "content-box",
                                transform: `translate(-50%, -50%) rotate(${item.angle}deg)`,
                                mixBlendMode: item.layer === "behind" ? "multiply" : "normal",
                                zIndex: isSel ? 20 : 10,
                              }}
                              title="Clique para selecionar • Arraste para mover"
                              className={`absolute rounded-lg transition-colors ${
                                item.kind === "text" ? "px-3 py-1.5" : "p-1"
                              } ${
                                isThisInteracting && interaction?.mode === "move"
                                  ? "cursor-grabbing"
                                  : "cursor-grab"
                              } ${
                                isSel
                                  ? "border border-dashed border-blue-500 ring-1 ring-blue-500/40"
                                  : "border border-dashed border-transparent hover:border-sky-400/70"
                              }`}
                            >
                              {item.kind === "text" ? (
                                <div
                                  style={{
                                    color: item.colorHex,
                                    opacity: item.opacity,
                                    fontSize: `${previewFontPx}px`,
                                    fontFamily: getFontCss(item.fontFamily),
                                    fontWeight: item.bold ? 700 : 400,
                                    fontStyle: item.italic ? "italic" : "normal",
                                    lineHeight: 1.18,
                                    whiteSpace: "pre",
                                    textAlign: "center",
                                  }}
                                  className="pointer-events-none select-none"
                                >
                                  {item.text}
                                </div>
                              ) : (
                                <img
                                  src={item.imageDataUrl}
                                  alt={item.imageName ?? "Marca d'água imagem"}
                                  draggable={false}
                                  style={{
                                    width: `${imgWidthPx}px`,
                                    maxWidth: "none",
                                    height: "auto",
                                    opacity: item.opacity,
                                  }}
                                  className="block max-w-none pointer-events-none select-none"
                                />
                              )}

                              {/* Direct Controls on Selected Watermark */}
                              {isSel && (
                                <>
                                  {/* Top Rotation Handle */}
                                  <div className="absolute -top-9 left-1/2 -translate-x-1/2 flex flex-col items-center">
                                    <button
                                      type="button"
                                      onPointerDown={(ev) => handleStartRotate(ev, item)}
                                      title={`Girar (${item.angle}° • Segure Shift p/ 15°)`}
                                      className="w-6 h-6 rounded-full pandora-gradient text-white shadow-md flex items-center justify-center cursor-grab active:cursor-grabbing hover:scale-110 transition-transform"
                                    >
                                      <RotateCw className="w-3 h-3" />
                                    </button>
                                    <div className="w-px h-3 bg-blue-600/80 pointer-events-none" />
                                  </div>

                                  {/* Top-Right Remove Button */}
                                  <button
                                    type="button"
                                    onPointerDown={(ev) => ev.stopPropagation()}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      handleRemoveItem(item.id);
                                    }}
                                    title="Remover esta marca d'água"
                                    className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow hover:bg-red-700 cursor-pointer"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>

                                  {/* Bottom-Right Pandora Semicircle Resize Grip */}
                                  <button
                                    type="button"
                                    onPointerDown={(ev) => handleStartResize(ev, item)}
                                    title="Arraste para aumentar ou diminuir o tamanho"
                                    className="absolute -bottom-2 -right-2 w-5 h-5 flex items-center justify-center cursor-nwse-resize group/grip"
                                  >
                                    <span className="w-4 h-2.5 rounded-b-full -rotate-45 pandora-gradient border-[1.5px] border-white shadow-md group-hover/grip:scale-115 transition-transform" />
                                  </button>

                                  {/* Live Telemetry Badge while transforming */}
                                  {isThisInteracting && (
                                    <span
                                      style={{ transform: `rotate(${-item.angle}deg)` }}
                                      className="absolute -bottom-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-zinc-900/90 text-white text-[10px] font-semibold whitespace-nowrap pointer-events-none tabular-nums"
                                    >
                                      {interaction.mode === "rotate"
                                        ? `${item.angle}°`
                                        : interaction.mode === "resize"
                                        ? item.kind === "text"
                                          ? `${item.fontSize} pt`
                                          : `${Math.round((item.imageWidthNorm ?? 0.34) * 100)}%`
                                        : `${Math.round(item.xNorm * 100)}% × ${Math.round(
                                            item.yNorm * 100
                                          )}%`}
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )
                  )}
                </div>
              </div>

              {/* ==================== RIGHT: MULTI-WATERMARK CONTROLS ==================== */}
              <div className="lg:col-span-4 space-y-3">
                {/* 1. Watermarks List + Add Text / Add Image Buttons */}
                <div className="surface-card rounded-2xl p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-main">
                      Marcas d'água ({items.length})
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleAddTextBox}
                        className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
                      >
                        <Plus className="w-3 h-3 text-[var(--accent-icon)]" />
                        Texto
                      </button>
                      <button
                        type="button"
                        onClick={handleAddImageWatermark}
                        className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
                      >
                        <ImagePlus className="w-3 h-3 text-[var(--accent-icon)]" />
                        Imagem
                      </button>
                    </div>
                  </div>

                  {items.length === 0 ? (
                    <div className="surface-subtle rounded-xl p-3 text-[11px] text-sub text-center">
                      Clique em <strong>+ Texto</strong> ou <strong>+ Imagem</strong> para adicionar uma marca d'água.
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                      {items.map((it, idx) => {
                        const active = it.id === selectedItem?.id;
                        const label =
                          it.kind === "text"
                            ? it.text.split("\n")[0]?.trim() || `Texto #${idx + 1}`
                            : it.imageName || `Imagem #${idx + 1}`;
                        return (
                          <div
                            key={it.id}
                            onClick={() => setSelectedId(it.id)}
                            className={`rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer transition ${
                              active ? "option-card-active" : "surface-subtle hover:opacity-90"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {it.kind === "text" ? (
                                <Type className="w-3.5 h-3.5 text-[var(--accent-icon)] shrink-0" />
                              ) : (
                                <ImageIcon className="w-3.5 h-3.5 text-[var(--accent-icon)] shrink-0" />
                              )}
                              <div className="min-w-0">
                                <div className="text-[11px] font-semibold text-main truncate">
                                  #{idx + 1} • {label}
                                </div>
                                <div className="text-[10px] text-muted truncate">
                                  {describeWatermarkScope(it)} •{" "}
                                  {it.layer === "behind" ? "Atrás" : "À frente"}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handleRemoveItem(it.id);
                              }}
                              title="Remover marca d'água"
                              className="p-1 rounded text-muted hover:text-red-600 cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 2. Selected Watermark Content, Style & Layer Controls */}
                {selectedItem && (
                  <>
                    <div className="surface-card rounded-2xl p-3.5 space-y-3 text-xs">
                      {selectedItem.kind === "text" ? (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-main">
                              <Type className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                              Texto da caixa selecionada
                            </span>
                            <span className="text-[10px] text-muted">Tempo real</span>
                          </div>
                          <textarea
                            rows={2}
                            value={selectedItem.text}
                            onChange={(e) =>
                              updateItem(selectedItem.id, { text: e.target.value })
                            }
                            placeholder="Ex.: CONFIDENCIAL&#10;USO INTERNO"
                            className="field-input w-full px-3 py-2 text-xs resize-none"
                          />
                        </>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <img
                              src={selectedItem.imageDataUrl}
                              alt="Miniatura"
                              className="w-10 h-10 rounded-lg object-contain bg-white border border-subtle p-1 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-[11px] font-semibold text-main truncate">
                                {selectedItem.imageName || "Imagem selecionada"}
                              </div>
                              <div className="text-[10px] text-muted">
                                Proporção original preservada
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const picked = await pickFiles({
                                multiple: false,
                                title: "Trocar imagem da marca d'água",
                                filters: [{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp"] }],
                              });
                              if (!picked[0]) return;
                              const b64 = await api.readFileBase64(picked[0]);
                              const lower = picked[0].toLowerCase();
                              const mime = lower.endsWith(".png")
                                ? "image/png"
                                : lower.endsWith(".webp")
                                ? "image/webp"
                                : "image/jpeg";
                              const dataUrl = `data:${mime};base64,${b64}`;
                              const dims = await new Promise<{ w: number; h: number }>((resolve) => {
                                const img = new Image();
                                img.onload = () =>
                                  resolve({ w: img.naturalWidth || 300, h: img.naturalHeight || 300 });
                                img.onerror = () => resolve({ w: 300, h: 300 });
                                img.src = dataUrl;
                              });
                              updateItem(selectedItem.id, {
                                imageDataUrl: dataUrl,
                                imageName: picked[0].split(/[\\/]/).pop() ?? "Imagem",
                                imageAspect: dims.w / dims.h,
                              });
                            }}
                            className="btn-secondary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer shrink-0"
                          >
                            Trocar
                          </button>
                        </div>
                      )}

                      {/* Layer Control: Behind PDF Content vs In Front of Content */}
                      <div className="space-y-1.5 pt-1 border-t border-subtle">
                        <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
                          <Layers className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                          Camada
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => updateItem(selectedItem.id, { layer: "behind" })}
                            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-[11px] cursor-pointer transition ${
                              selectedItem.layer === "behind" ? "tab-btn-active" : "tab-btn"
                            }`}
                          >
                            <SendToBack className="w-3.5 h-3.5 shrink-0" />
                            Atrás do texto
                          </button>
                          <button
                            type="button"
                            onClick={() => updateItem(selectedItem.id, { layer: "front" })}
                            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-[11px] cursor-pointer transition ${
                              selectedItem.layer === "front" ? "tab-btn-active" : "tab-btn"
                            }`}
                          >
                            <BringToFront className="w-3.5 h-3.5 shrink-0" />
                            À frente de tudo
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Font Family (Top 10) & Color Card (Text items only) */}
                    {selectedItem.kind === "text" && (
                      <div className="surface-card rounded-2xl p-3.5 space-y-3 text-xs">
                        <div className="inline-flex items-center gap-1.5 font-semibold text-main">
                          <Palette className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                          Fonte (Top 10) e cor
                        </div>

                        <PandoraSelect
                          value={selectedItem.fontFamily}
                          onChange={(val) =>
                            updateItem(selectedItem.id, { fontFamily: val })
                          }
                          options={TOP_10_FONTS.map((f) => ({
                            value: f.id,
                            label: f.label,
                            style: { fontFamily: f.css },
                          }))}
                          triggerStyle={{ fontFamily: getFontCss(selectedItem.fontFamily) }}
                          className="w-full"
                          ariaLabel="Selecionar fonte da marca d'água"
                        />

                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              updateItem(selectedItem.id, { bold: !selectedItem.bold })
                            }
                            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11px] cursor-pointer transition ${
                              selectedItem.bold ? "tab-btn-active" : "tab-btn"
                            }`}
                          >
                            <Bold className="w-3.5 h-3.5" />
                            Negrito
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateItem(selectedItem.id, { italic: !selectedItem.italic })
                            }
                            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11px] cursor-pointer transition ${
                              selectedItem.italic ? "tab-btn-active" : "tab-btn"
                            }`}
                          >
                            <Italic className="w-3.5 h-3.5" />
                            Itálico
                          </button>
                        </div>

                        <div className="space-y-1.5 pt-1 border-t border-subtle">
                          <div className="flex items-center justify-between text-[11px] text-muted">
                            <span>Cor da fonte</span>
                            <span className="font-mono uppercase text-[10px] text-sub">
                              {selectedItem.colorHex}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {PRESET_COLORS.map((c) => {
                              const active =
                                selectedItem.colorHex.toLowerCase() === c.hex.toLowerCase();
                              return (
                                <button
                                  key={c.hex}
                                  type="button"
                                  onClick={() =>
                                    updateItem(selectedItem.id, { colorHex: c.hex })
                                  }
                                  title={c.label}
                                  style={{ backgroundColor: c.hex }}
                                  className={`w-7 h-7 rounded-full cursor-pointer transition-all ${
                                    active
                                      ? "ring-2 ring-blue-500 ring-offset-2 ring-offset-[var(--bg-card)] scale-105 shadow-sm"
                                      : "ring-1 ring-black/15 dark:ring-white/20 hover:scale-105 shadow-xs"
                                  }`}
                                />
                              );
                            })}
                            {(() => {
                              const isCustomColor = !PRESET_COLORS.some(
                                (c) =>
                                  c.hex.toLowerCase() ===
                                  selectedItem.colorHex.toLowerCase()
                              );
                              return (
                                <label
                                  title={
                                    isCustomColor
                                      ? `Cor personalizada (${selectedItem.colorHex.toUpperCase()}) — clique para alterar`
                                      : "Escolher qualquer cor personalizada"
                                  }
                                  aria-label="Escolher qualquer cor personalizada"
                                  style={{
                                    background:
                                      "conic-gradient(from 215deg, #f43f5e, #f97316, #eab308, #22c55e, #06b6d4, #3b82f6, #8b5cf6, #ec4899, #f43f5e)",
                                  }}
                                  className={`relative w-7 h-7 rounded-full p-[2.5px] cursor-pointer transition-all inline-flex items-center justify-center shadow-[0_1px_3px_rgba(11,19,43,0.22),inset_0_0_0_0.5px_rgba(255,255,255,0.45)] dark:shadow-[0_2px_6px_rgba(0,0,0,0.6),inset_0_0_0_0.5px_rgba(255,255,255,0.25)] ${
                                    isCustomColor
                                      ? "ring-2 ring-blue-500 ring-offset-2 ring-offset-[var(--bg-card)] scale-105"
                                      : "hover:scale-105"
                                  }`}
                                >
                                  <span
                                    style={
                                      isCustomColor
                                        ? { backgroundColor: selectedItem.colorHex }
                                        : undefined
                                    }
                                    className={`w-full h-full rounded-full flex items-center justify-center transition-colors ${
                                      isCustomColor
                                        ? "ring-[1.5px] ring-[var(--bg-card)]"
                                        : "bg-[var(--bg-card)] ring-1 ring-black/10 dark:ring-white/15"
                                    }`}
                                  >
                                    {!isCustomColor && (
                                      <Pipette className="w-3 h-3 text-[var(--text-sub)]" />
                                    )}
                                  </span>
                                  <input
                                    type="color"
                                    value={selectedItem.colorHex}
                                    onChange={(e) =>
                                      updateItem(selectedItem.id, {
                                        colorHex: e.target.value,
                                      })
                                    }
                                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                  />
                                </label>
                              );
                            })()}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Size, Opacity, Rotation & Center Card */}
                    <div className="surface-card rounded-2xl p-3.5 space-y-2.5 text-xs">
                      {/* Opacity */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted">Opacidade</span>
                          <span className="font-semibold text-main tabular-nums">
                            {Math.round(selectedItem.opacity * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min="0.05"
                          max="1"
                          step="0.01"
                          value={selectedItem.opacity}
                          onChange={(e) =>
                            updateItem(selectedItem.id, {
                              opacity: parseFloat(e.target.value),
                            })
                          }
                          className="w-full accent-blue-600"
                        />
                      </div>

                      {/* Size (pt for text, % of page width for image) */}
                      {selectedItem.kind === "text" ? (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-muted">Tamanho da fonte</span>
                            <span className="font-semibold text-main tabular-nums">
                              {selectedItem.fontSize} pt
                            </span>
                          </div>
                          <input
                            type="range"
                            min="12"
                            max="180"
                            step="1"
                            value={selectedItem.fontSize}
                            onChange={(e) =>
                              updateItem(selectedItem.id, {
                                fontSize: parseInt(e.target.value, 10),
                              })
                            }
                            className="w-full accent-blue-600"
                          />
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-muted">Tamanho da imagem</span>
                            <span className="font-semibold text-main tabular-nums">
                              {Math.round((selectedItem.imageWidthNorm ?? 0.34) * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min="0.08"
                            max="0.95"
                            step="0.01"
                            value={selectedItem.imageWidthNorm ?? 0.34}
                            onChange={(e) =>
                              updateItem(selectedItem.id, {
                                imageWidthNorm: parseFloat(e.target.value),
                              })
                            }
                            className="w-full accent-blue-600"
                          />
                        </div>
                      )}

                      {/* Angle */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted">Rotação</span>
                          <span className="font-semibold text-main tabular-nums">
                            {selectedItem.angle}°
                          </span>
                        </div>
                        <input
                          type="range"
                          min="-180"
                          max="180"
                          step="1"
                          value={selectedItem.angle}
                          onChange={(e) =>
                            updateItem(selectedItem.id, {
                              angle: parseInt(e.target.value, 10),
                            })
                          }
                          className="w-full accent-blue-600"
                        />
                        <div className="flex items-center gap-1">
                          {[-45, 0, 45, 90].map((deg) => (
                            <button
                              key={deg}
                              type="button"
                              onClick={() => updateItem(selectedItem.id, { angle: deg })}
                              className={`flex-1 py-1 rounded-lg text-[10px] tabular-nums cursor-pointer ${
                                selectedItem.angle === deg ? "tab-btn-active" : "tab-btn"
                              }`}
                            >
                              {deg}°
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-subtle">
                        <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                          <Move className="w-3 h-3" />
                          Posição rápida
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateItem(selectedItem.id, { xNorm: 0.5, yNorm: 0.5 })
                          }
                          className="btn-secondary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
                        >
                          Centralizar
                        </button>
                      </div>
                    </div>

                    {/* Per-Item or Global Synced Page Scope + Apply Button */}
                    <div className="surface-card rounded-2xl p-3.5 space-y-2.5 text-xs">
                      <div className="text-[11px] font-semibold text-main">
                        {syncPagesAll
                          ? "Páginas (todas as marcas d'água)"
                          : "Páginas desta marca d'água"}
                      </div>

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
                            onClick={() =>
                              updateScopeForTarget(selectedItem.id, {
                                scope: id,
                                originPage: pageNum,
                              })
                            }
                            className={`px-2.5 py-1 rounded-full text-[11px] cursor-pointer ${
                              selectedItem.scope === id ? "tab-btn-active" : "tab-btn"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {selectedItem.scope === "custom" && (
                        <input
                          type="text"
                          value={selectedItem.customPages}
                          onChange={(e) =>
                            updateScopeForTarget(selectedItem.id, {
                              customPages: e.target.value,
                            })
                          }
                          placeholder="Ex.: 1, 3-5, 7"
                          className="field-input w-full px-3 py-1.5 text-xs"
                        />
                      )}

                      <label className="flex items-center gap-2 pt-1.5 border-t border-subtle text-[11px] text-sub cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={syncPagesAll}
                          onChange={(e) => handleToggleSyncPages(e.target.checked)}
                        />
                        <span>Usar as mesmas páginas para todas as marcas</span>
                      </label>

                      <button
                        type="button"
                        disabled={busy || !hasValidPayload}
                        onClick={handleApply}
                        className="btn-primary w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs cursor-pointer"
                      >
                        {busy ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Stamp className="w-4 h-4" />
                        )}
                        Aplicar {items.length > 1 ? `${items.length} marcas d'água` : "marca d'água"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
