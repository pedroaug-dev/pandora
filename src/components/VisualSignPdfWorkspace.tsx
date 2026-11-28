import React, { useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  Award,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileKey2,
  ImagePlus,
  Loader2,
  Maximize2,
  MonitorCheck,
  PenTool,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  CertificateInfo,
  FileEntryInfo,
  JobTelemetry,
  PdfVisualOverlay,
} from "@/types/pandora";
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

interface VisualSignPdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
  onJobDone: () => void;
}

type SignPlacementKind = "drawn" | "cert_seal" | "drawn_and_cert";

interface SignPlacement {
  id: string;
  originPage: number;
  xNorm: number;
  yNorm: number;
  wNorm: number;
  hNorm: number;
  kind: SignPlacementKind;
  previewImageUrl: string;
  scopeMode: PageScopeMode;
  customPages: string;
}

interface StrokePath {
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>;
}

const PEN_COLORS = [
  { id: "navy", label: "Azul caneta", hex: "#11224e" },
  { id: "black", label: "Preto", hex: "#111827" },
  { id: "red", label: "Vermelho", hex: "#b91c1c" },
];

/**
 * Generates a crisp, high-DPI transparent PNG seal combining optional drawn signature + ICP-Brasil / A1 certificate info.
 */
async function buildCertificateSealPng(
  cert: CertificateInfo,
  drawnDataUrl: string | null,
  reason: string,
  location: string
): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 300;
  const ctx = canvas.getContext("2d");
  if (!ctx) return drawnDataUrl ?? "";

  // Clean translucent card with crisp accent border
  ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
  ctx.strokeStyle = "#ea580c";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(6, 6, canvas.width - 12, canvas.height - 12, 18);
  ctx.fill();
  ctx.stroke();

  // Left vertical accent bar
  ctx.fillStyle = "#ea580c";
  ctx.fillRect(6, 22, 12, canvas.height - 44);

  let textStartX = 44;

  // Optional drawn rubric on the left half
  if (drawnDataUrl) {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = drawnDataUrl;
      });
      const boxW = 340;
      const boxH = 220;
      const scale = Math.min(boxW / Math.max(1, img.width), boxH / Math.max(1, img.height));
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, 36 + (boxW - dw) / 2, 40 + (boxH - dh) / 2, dw, dh);

      // Subtle vertical divider
      ctx.strokeStyle = "#e4e4e7";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(392, 34);
      ctx.lineTo(392, canvas.height - 34);
      ctx.stroke();
      textStartX = 418;
    } catch {
      // Fallback to seal-only layout
    }
  }

  const maxW = canvas.width - textStartX - 28;
  const nowStr = new Date().toLocaleString("pt-BR");

  ctx.fillStyle = "#c2410c";
  ctx.font = "700 22px 'Segoe UI', Arial, sans-serif";
  ctx.fillText("ASSINADO DIGITALMENTE (CERTIFICADO A1)", textStartX, 58, maxW);

  ctx.fillStyle = "#09090b";
  ctx.font = "700 30px 'Segoe UI', Arial, sans-serif";
  ctx.fillText(cert.subject_cn, textStartX, 108, maxW);

  ctx.fillStyle = "#3f3f46";
  ctx.font = "500 22px 'Segoe UI', Arial, sans-serif";
  ctx.fillText(`Emissor: ${cert.issuer_cn}`, textStartX, 150, maxW);
  ctx.fillText(`Data/Hora: ${nowStr}`, textStartX, 184, maxW);

  const metaParts: string[] = [];
  if (reason.trim()) metaParts.push(`Motivo: ${reason.trim()}`);
  if (location.trim()) metaParts.push(`Local: ${location.trim()}`);
  if (metaParts.length > 0) {
    ctx.fillText(metaParts.join(" • "), textStartX, 218, maxW);
  }

  ctx.fillStyle = "#71717a";
  ctx.font = "500 18px Consolas, monospace";
  ctx.fillText(
    `SHA-256: ${cert.thumbprint_sha256.slice(0, 28)}... • Validade: ${cert.valid_to}`,
    textStartX,
    258,
    maxW
  );

  return canvas.toDataURL("image/png");
}

function redrawStrokes(
  canvas: HTMLCanvasElement,
  strokes: StrokePath[],
  showGuide: boolean
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (showGuide) {
    ctx.save();
    ctx.strokeStyle = "#e4e4e7";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 6]);
    const y = Math.round(canvas.height * 0.76);
    ctx.beginPath();
    ctx.moveTo(32, y);
    ctx.lineTo(canvas.width - 32, y);
    ctx.stroke();
    ctx.restore();
  }

  for (const s of strokes) {
    if (s.points.length === 0) continue;
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (s.points.length === 1) {
      ctx.beginPath();
      ctx.arc(s.points[0].x, s.points[0].y, s.width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length - 1; i++) {
        const midX = (s.points[i].x + s.points[i + 1].x) / 2;
        const midY = (s.points[i].y + s.points[i + 1].y) / 2;
        ctx.quadraticCurveTo(s.points[i].x, s.points[i].y, midX, midY);
      }
      const last = s.points[s.points.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * Exports strokes trimmed tightly to their bounding box on a transparent PNG so the signature fills any demarcated PDF area cleanly!
 */
function exportTrimmedSignaturePng(
  strokes: StrokePath[],
  canvasW: number,
  canvasH: number
): string | null {
  if (strokes.length === 0) return null;
  let minX = canvasW;
  let minY = canvasH;
  let maxX = 0;
  let maxY = 0;
  let maxStroke = 4;

  for (const s of strokes) {
    maxStroke = Math.max(maxStroke, s.width);
    for (const p of s.points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  const pad = Math.ceil(maxStroke * 2 + 12);
  const sx = Math.max(0, Math.floor(minX - pad));
  const sy = Math.max(0, Math.floor(minY - pad));
  const ex = Math.min(canvasW, Math.ceil(maxX + pad));
  const ey = Math.min(canvasH, Math.ceil(maxY + pad));
  const w = Math.max(32, ex - sx);
  const h = Math.max(24, ey - sy);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.translate(-sx, -sy);
  redrawStrokes(out, strokes, false);
  return out.toDataURL("image/png");
}

/**
 * Dedicated Pro PDF Signer Workspace:
 * - Compact signature pad + Expand icon -> Centered glassmorphic modal over blurred backdrop (`backdrop-blur-md`)
 * - Import digital certificate (.pfx / .p12 A1 / ICP-Brasil) with password validation + real PKCS#7 cryptographic signing
 * - Interactive Click-and-Drag area demarcation directly inside the PDF page
 * - Flexible per-area page scope ("Somente nesta página", "Todas", "Páginas específicas", "Última", "Primeira e última")
 */
export const VisualSignPdfWorkspace: React.FC<VisualSignPdfWorkspaceProps> = ({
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
  const [loadingPage, setLoadingPage] = useState(false);

  // Drawn / imported signature state
  const [strokes, setStrokes] = useState<StrokePath[]>([]);
  const [penColor, setPenColor] = useState(PEN_COLORS[0].hex);
  const [penWidth, setPenWidth] = useState(3.5);
  const [sigDataUrl, setSigDataUrl] = useState<string | null>(null);
  const [sigModalOpen, setSigModalOpen] = useState(false);
  const modalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inlineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStrokeRef = useRef<StrokePath | null>(null);

  // Digital certificate (.pfx / .p12) state
  const [certPath, setCertPath] = useState<string>("");
  const [certPassword, setCertPassword] = useState<string>("");
  const [showCertPwd, setShowCertPwd] = useState(false);
  const [certInfo, setCertInfo] = useState<CertificateInfo | null>(null);
  const [certLoading, setCertLoading] = useState(false);
  const [certReason, setCertReason] = useState("Documento assinado eletronicamente");
  const [certLocation, setCertLocation] = useState("Brasil");
  const [certSourceTab, setCertSourceTab] = useState<"machine" | "pfx">("machine");
  const [machineCerts, setMachineCerts] = useState<CertificateInfo[]>([]);
  const [loadingMachineCerts, setLoadingMachineCerts] = useState(false);

  const scanMachineCertificates = async (notify = false) => {
    setLoadingMachineCerts(true);
    try {
      const list = await api.pdfListMachineCertificates();
      setMachineCerts(list);
      if (notify) {
        pushToast({
          kind: list.length > 0 ? "success" : "info",
          title:
            list.length > 0
              ? `${list.length} certificado(s) detectado(s) no Windows`
              : "Nenhum certificado ativo encontrado na máquina",
          subtitle:
            list.length > 0
              ? "Clique em um certificado para selecionar"
              : "Conecte seu token A3 ou use a aba 'Importar .pfx'",
        });
      }
    } catch (e) {
      if (notify) setError(extractErrorMessage(e));
    } finally {
      setLoadingMachineCerts(false);
    }
  };

  useEffect(() => {
    scanMachineCertificates(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Placement mode & default page scope
  const [placementKind, setPlacementKind] = useState<SignPlacementKind>("drawn");
  const [defaultScope, setDefaultScope] = useState<PageScopeMode>("current");
  const [defaultCustomPages, setDefaultCustomPages] = useState("1");

  // Demarcated areas + live drag marquee
  const [placements, setPlacements] = useState<SignPlacement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  // Job state
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Load PDF once per file
  useEffect(() => {
    let cancelled = false;
    let loaded: pdfjsLib.PDFDocumentProxy | null = null;
    async function load() {
      if (!activeFile) {
        setPdfDoc(null);
        setPageImg(null);
        setTotalPages(0);
        setPlacements([]);
        setSelectedId(null);
        return;
      }
      setLoadingPage(true);
      setError(null);
      setJob(null);
      setPlacements([]);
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

  // Render active page at crisp scale
  useEffect(() => {
    let cancelled = false;
    async function render() {
      if (!pdfDoc || totalPages === 0) return;
      setLoadingPage(true);
      try {
        const clamped = Math.max(1, Math.min(totalPages, pageNum));
        const page = await pdfDoc.getPage(clamped);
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

  // Keep modal canvas synced whenever opened or strokes change
  useEffect(() => {
    if (sigModalOpen && modalCanvasRef.current) {
      redrawStrokes(modalCanvasRef.current, strokes, true);
    }
  }, [sigModalOpen, strokes]);

  // Keep compact inline canvas synced when closed
  useEffect(() => {
    if (!sigModalOpen && inlineCanvasRef.current) {
      const c = inlineCanvasRef.current;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, c.width, c.height);
      if (sigDataUrl) {
        const img = new Image();
        img.onload = () => {
          ctx.clearRect(0, 0, c.width, c.height);
          const scale = Math.min((c.width - 16) / Math.max(1, img.width), (c.height - 16) / Math.max(1, img.height));
          const dw = img.width * scale;
          const dh = img.height * scale;
          ctx.drawImage(img, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
        };
        img.src = sigDataUrl;
      }
    }
  }, [sigModalOpen, sigDataUrl]);

  // Modal canvas pointer drawing
  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>, c: HTMLCanvasElement) => {
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * c.width,
      y: ((e.clientY - rect.top) / rect.height) * c.height,
    };
  };

  const handleModalPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = modalCanvasRef.current;
    if (!c) return;
    c.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e, c);
    const stroke: StrokePath = { color: penColor, width: penWidth, points: [pt] };
    activeStrokeRef.current = stroke;
    redrawStrokes(c, [...strokes, stroke], true);
  };

  const handleModalPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = modalCanvasRef.current;
    const active = activeStrokeRef.current;
    if (!c || !active) return;
    active.points.push(getCanvasPoint(e, c));
    redrawStrokes(c, [...strokes, active], true);
  };

  const handleModalPointerUp = () => {
    const active = activeStrokeRef.current;
    if (!active) return;
    activeStrokeRef.current = null;
    setStrokes((prev) => [...prev, active]);
  };

  const confirmModalSignature = () => {
    const c = modalCanvasRef.current;
    if (!c) return;
    const png = exportTrimmedSignaturePng(strokes, c.width, c.height);
    setSigDataUrl(png);
    setSigModalOpen(false);
    if (png) {
      pushToast({
        kind: "info",
        title: "Assinatura pronta",
        subtitle: "Agora clique e arraste sobre o PDF para demarcar a área.",
      });
    }
  };

  const handleImportSignatureImage = async () => {
    const picked = await pickFiles({
      multiple: false,
      title: "Selecionar imagem da assinatura (PNG/JPG)",
      filters: [{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (!picked[0]) return;
    try {
      const b64 = await api.readFileBase64(picked[0]);
      const ext = picked[0].toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      setSigDataUrl(`data:${ext};base64,${b64}`);
      setStrokes([]);
      pushToast({
        kind: "success",
        title: "Assinatura importada",
        subtitle: "Clique e arraste no PDF para demarcar onde ela ficará.",
      });
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  const handlePickCertificate = async () => {
    const picked = await pickFiles({
      multiple: false,
      title: "Importar certificado digital A1 (.pfx / .p12)",
      filters: [{ name: "Certificado Digital", extensions: ["pfx", "p12"] }],
    });
    if (!picked[0]) return;
    setCertPath(picked[0]);
    setCertInfo(null);
    setError(null);
  };

  const handleValidateCertificate = async () => {
    if (!certPath) return;
    setCertLoading(true);
    setError(null);
    try {
      const info = await api.pdfInspectCertificate(certPath, certPassword);
      setCertInfo(info);
      setPlacementKind(sigDataUrl ? "drawn_and_cert" : "cert_seal");
      pushToast({
        kind: "success",
        title: "Certificado digital validado",
        subtitle: info.subject_cn,
      });
    } catch (e) {
      setCertInfo(null);
      setError(extractErrorMessage(e));
    } finally {
      setCertLoading(false);
    }
  };

  // Interactive Click & Drag area demarcation directly on the PDF page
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
    // Validate that the user has prepared either a signature or a validated certificate
    if (placementKind === "drawn" && !sigDataUrl) {
      setError("Desenhe (clique em Expandir) ou importe sua assinatura antes de demarcar a área no PDF.");
      return;
    }
    if ((placementKind === "cert_seal" || placementKind === "drawn_and_cert") && !certInfo) {
      setError("Importe e valide um certificado digital (.pfx/.p12) antes de demarcar o selo do certificado.");
      return;
    }
    if (placementKind === "drawn_and_cert" && !sigDataUrl) {
      setError("Desenhe sua assinatura ou selecione 'Apenas selo do certificado'.");
      return;
    }

    setError(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getStageNorm(e.clientX, e.clientY);
    setDragBox({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    const pt = getStageNorm(e.clientX, e.clientY);
    setDragBox((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
  };

  const handleStagePointerUp = async () => {
    if (!dragBox) return;
    const box = dragBox;
    setDragBox(null);

    let x = Math.min(box.startX, box.curX);
    let y = Math.min(box.startY, box.curY);
    let w = Math.abs(box.curX - box.startX);
    let h = Math.abs(box.curY - box.startY);

    // If user performed a simple click instead of dragging, place a clean default rectangle centered on the click
    if (w < 0.025 && h < 0.015) {
      w = placementKind === "drawn" ? 0.28 : 0.42;
      h = placementKind === "drawn" ? 0.095 : 0.125;
      x = Math.max(0, Math.min(1 - w, box.startX - w / 2));
      y = Math.max(0, Math.min(1 - h, box.startY - h / 2));
    } else {
      w = Math.max(0.06, Math.min(1 - x, w));
      h = Math.max(0.03, Math.min(1 - y, h));
    }

    let previewUrl = sigDataUrl ?? "";
    if (placementKind === "cert_seal" && certInfo) {
      previewUrl = await buildCertificateSealPng(certInfo, null, certReason, certLocation);
    } else if (placementKind === "drawn_and_cert" && certInfo) {
      previewUrl = await buildCertificateSealPng(certInfo, sigDataUrl, certReason, certLocation);
    }

    const id = `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nextItem: SignPlacement = {
      id,
      originPage: pageNum,
      xNorm: x,
      yNorm: y,
      wNorm: w,
      hNorm: h,
      kind: placementKind,
      previewImageUrl: previewUrl,
      scopeMode: defaultScope,
      customPages: defaultCustomPages || String(pageNum),
    };
    setPlacements((prev) => [...prev, nextItem]);
    setSelectedId(id);
  };

  const updatePlacementScope = (
    id: string,
    patch: Partial<Pick<SignPlacement, "scopeMode" | "customPages">>
  ) => {
    setPlacements((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const removePlacement = (id: string) => {
    setPlacements((prev) => prev.filter((p) => p.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  // Placements visible on the current page (including ones replicated from another page via scope!)
  const visibleOnPage = useMemo(() => {
    return placements
      .map((p) => {
        const pages = resolveScopePages(p.scopeMode, p.originPage, totalPages, p.customPages);
        return { item: p, pages, hitsCurrent: pages.includes(pageNum) };
      })
      .filter((x) => x.hitsCurrent);
  }, [placements, pageNum, totalPages]);

  const totalAppliedInstances = useMemo(() => {
    return placements.reduce(
      (acc, p) =>
        acc + resolveScopePages(p.scopeMode, p.originPage, totalPages, p.customPages).length,
      0
    );
  }, [placements, totalPages]);

  const selectedPlacement = placements.find((p) => p.id === selectedId) ?? placements[placements.length - 1] ?? null;

  const jumpToPage = (target: number) => {
    if (totalPages <= 0) return;
    const clamped = Math.max(1, Math.min(totalPages, target));
    setPageNum(clamped);
    setPageInput(String(clamped));
  };

  const handleSignAndSave = async (choosePath: boolean) => {
    if (!activeFile) return;
    if (placements.length === 0 && !certInfo) {
      setError("Demarque ao menos uma área de assinatura no PDF ou valide um certificado digital.");
      return;
    }

    let customOut: string | null = null;
    if (choosePath) {
      const stem = activeFile.name.replace(/\.pdf$/i, "");
      customOut = await pickSaveFile({
        title: "Salvar PDF assinado como",
        defaultPath: `${stem}_assinado.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!customOut) return;
    }

    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const expandedOverlays: PdfVisualOverlay[] = [];
      for (const pl of placements) {
        const targetPages = resolveScopePages(
          pl.scopeMode,
          pl.originPage,
          totalPages,
          pl.customPages
        );
        for (const p of targetPages) {
          expandedOverlays.push({
            page_number: p,
            kind: "signature_png",
            x_norm: pl.xNorm,
            y_norm: pl.yNorm,
            w_norm: pl.wNorm,
            h_norm: pl.hNorm,
            text: null,
            font_size: null,
            image_base64: pl.previewImageUrl,
          });
        }
      }

      const isMachineCert = certInfo?.source === "windows_store" && Boolean(certInfo.thumbprint);
      const res = await api.pdfSignDocument({
        inputPath: activeFile.path,
        overlays: expandedOverlays,
        certPath: certInfo && !isMachineCert ? certPath : null,
        certPassword: certInfo && !isMachineCert ? certPassword : null,
        certThumbprint: isMachineCert ? certInfo?.thumbprint ?? null : null,
        reason: certInfo ? certReason : null,
        location: certInfo ? certLocation : null,
        outputPath: customOut,
      });
      setJob(res);
      pushJobToast(res);
      onJobDone();
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro ao assinar PDF", subtitle: msg });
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
            title="Selecionar PDF para assinar"
            subtitle="Desenhe sua assinatura em tela expandida, importe certificado digital (.pfx/.p12) e demarque a área no PDF"
            files={files}
            onChange={onChangeFiles}
            multiple={false}
            showPreview={false}
            filters={[{ name: "PDF", extensions: ["pdf"] }]}
          />

          {activeFile && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* ==================== LEFT: INTERACTIVE PDF PAGE WITH DRAG-TO-DEMARCATE ==================== */}
          <div className="lg:col-span-8 surface-card rounded-2xl overflow-hidden">
            {/* Adobe-style Page Navigation & Zoom Bar */}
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
                  title="Próxima página"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <span className="text-[11px] font-medium text-[var(--accent-text)]">
                Clique e arraste na página para demarcar a área da assinatura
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

            {/* Interactive PDF Page Canvas */}
            <div className="p-4 pb-8 bg-zinc-200/70 dark:bg-[#0b0b10] h-[78vh] min-h-[720px] max-h-[980px] overflow-auto flex justify-center items-start">
              {loadingPage && !pageImg ? (
                <div className="py-24 flex items-center gap-2 text-xs text-sub">
                  <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-icon)]" />
                  Renderizando página do PDF...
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

                    {/* Existing Demarcated Signature Areas on this page */}
                    {visibleOnPage.map(({ item, pages }) => {
                      const isSel = item.id === selectedPlacement?.id;
                      const isReplicated = item.originPage !== pageNum;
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
                          }}
                          className={`absolute rounded-md flex items-center justify-center transition group ${
                            isSel
                              ? "ring-2 ring-orange-500 bg-orange-500/8 border border-orange-500"
                              : "border-2 border-dashed border-orange-500/80 bg-orange-500/5 hover:bg-orange-500/10"
                          }`}
                        >
                          <img
                            src={item.previewImageUrl}
                            alt="Assinatura demarcada"
                            draggable={false}
                            className="w-full h-full object-contain pointer-events-none p-0.5"
                          />
                          <span className="absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-zinc-900/85 text-white text-[9px] font-semibold whitespace-nowrap pointer-events-none">
                            {isReplicated
                              ? `Replicada (${pages.length} págs.)`
                              : pages.length > 1
                              ? `${pages.length} págs.`
                              : `Pág. ${pageNum}`}
                          </span>
                          <button
                            type="button"
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              removePlacement(item.id);
                            }}
                            title="Remover esta área"
                            className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow hover:bg-red-700 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}

                    {/* Live Drag-to-Demarcate Marquee */}
                    {dragBox && (
                      <div
                        style={{
                          left: `${Math.min(dragBox.startX, dragBox.curX) * 100}%`,
                          top: `${Math.min(dragBox.startY, dragBox.curY) * 100}%`,
                          width: `${Math.abs(dragBox.curX - dragBox.startX) * 100}%`,
                          height: `${Math.abs(dragBox.curY - dragBox.startY) * 100}%`,
                        }}
                        className="absolute border-2 border-dashed border-orange-500 bg-orange-500/15 rounded-md pointer-events-none flex items-center justify-center"
                      >
                        <span className="px-2 py-0.5 rounded bg-orange-600 text-white text-[10px] font-semibold">
                          Área da assinatura
                        </span>
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          </div>

          {/* ==================== RIGHT: DEDICATED SIGNER CONTROLS ==================== */}
          <div className="lg:col-span-4 space-y-3.5">
            {/* 1. Drawn Signature Pad Card + Expand Icon */}
            <div className="surface-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-main">
                  <PenTool className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                  Desenhar assinatura
                </div>
                <div className="flex items-center gap-1">
                  {sigDataUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setStrokes([]);
                        setSigDataUrl(null);
                      }}
                      title="Limpar assinatura"
                      className="btn-secondary p-1.5 rounded-lg text-muted hover:text-red-600 cursor-pointer"
                    >
                      <Eraser className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSigModalOpen(true)}
                    title="Expandir quadro de assinatura no centro da tela"
                    className="btn-primary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    Expandir
                  </button>
                </div>
              </div>

              {/* Compact Signature Preview Box — clicking expands the centered modal */}
              <div
                onClick={() => setSigModalOpen(true)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") setSigModalOpen(true);
                }}
                title="Clique para abrir a tela ampliada de assinatura"
                className="relative w-full h-28 rounded-xl border border-dashed border-[var(--border-strong)] bg-white dark:bg-zinc-950/90 flex items-center justify-center overflow-hidden cursor-pointer hover:border-orange-500 transition group"
              >
                <canvas
                  ref={inlineCanvasRef}
                  width={320}
                  height={112}
                  className="w-full h-full object-contain pointer-events-none"
                />
                {!sigDataUrl && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-muted group-hover:text-[var(--accent-text)] transition">
                    <Maximize2 className="w-4 h-4" />
                    <span className="text-[11px] font-medium">
                      Clique para expandir e desenhar
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleImportSignatureImage}
                className="btn-secondary w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-[11px] cursor-pointer"
              >
                <ImagePlus className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                Importar imagem da assinatura (PNG/JPG)
              </button>
            </div>

            {/* 2. Digital Certificate Card (Windows Local Store like gov.br + Import .pfx/.p12) */}
            <div className="surface-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-main">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent-icon)]" />
                  Certificado digital (A1 / A3)
                </div>
                {certInfo && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      certInfo.is_valid_now
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {certInfo.is_valid_now ? "Válido" : "Expirado"}
                  </span>
                )}
              </div>

              {/* Dual Source Switcher: Windows Local Machine vs Import .pfx/.p12 */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl surface-subtle text-[11px]">
                <button
                  type="button"
                  onClick={() => setCertSourceTab("machine")}
                  className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg font-medium cursor-pointer transition ${
                    certSourceTab === "machine"
                      ? "sunfox-gradient text-white font-semibold"
                      : "text-sub hover:text-main"
                  }`}
                >
                  <MonitorCheck className="w-3.5 h-3.5" />
                  Nesta máquina
                </button>
                <button
                  type="button"
                  onClick={() => setCertSourceTab("pfx")}
                  className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg font-medium cursor-pointer transition ${
                    certSourceTab === "pfx"
                      ? "sunfox-gradient text-white font-semibold"
                      : "text-sub hover:text-main"
                  }`}
                >
                  <FileKey2 className="w-3.5 h-3.5" />
                  Importar .pfx
                </button>
              </div>

              {/* TAB A: Active Certificates Installed in Windows (like gov.br / browser) */}
              {certSourceTab === "machine" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-muted">
                    <span>Certificados ativos no Windows</span>
                    <button
                      type="button"
                      disabled={loadingMachineCerts}
                      onClick={() => scanMachineCertificates(true)}
                      className="inline-flex items-center gap-1 text-[var(--accent-text)] font-medium hover:underline cursor-pointer disabled:opacity-45"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${loadingMachineCerts ? "animate-spin" : ""}`}
                      />
                      Detectar
                    </button>
                  </div>

                  {loadingMachineCerts && machineCerts.length === 0 ? (
                    <div className="surface-subtle rounded-xl p-3 flex items-center gap-2 text-[11px] text-sub">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-icon)]" />
                      Buscando certificados instalados (A1 / Token A3)...
                    </div>
                  ) : machineCerts.length === 0 ? (
                    <div className="surface-subtle rounded-xl p-3 text-[11px] text-sub leading-relaxed">
                      Nenhum certificado pessoal ativo detectado neste computador. Conecte seu token USB/cartão A3 e clique em <strong className="text-main">Detectar</strong>, ou use <strong className="text-main">Importar .pfx</strong>.
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                      {machineCerts.map((mc) => {
                        const isSelected =
                          certInfo?.source === "windows_store" &&
                          certInfo.thumbprint === mc.thumbprint;
                        return (
                          <button
                            key={mc.thumbprint || mc.serial_number}
                            type="button"
                            onClick={() => {
                              if (isSelected) {
                                setCertInfo(null);
                                if (placementKind !== "drawn") setPlacementKind("drawn");
                              } else {
                                setCertInfo(mc);
                                setPlacementKind(sigDataUrl ? "drawn_and_cert" : "cert_seal");
                                pushToast({
                                  kind: "success",
                                  title: "Certificado da máquina selecionado",
                                  subtitle: mc.subject_cn,
                                });
                              }
                            }}
                            className={`w-full text-left rounded-xl p-2.5 transition cursor-pointer ${
                              isSelected ? "option-card-active" : "option-card"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-main truncate">
                                {mc.subject_cn}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-semibold shrink-0 ${
                                  mc.is_valid_now
                                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                    : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                }`}
                              >
                                {mc.is_valid_now ? "Ativo" : "Expirado"}
                              </span>
                            </div>
                            <div className="text-[10px] text-muted truncate mt-0.5">
                              {mc.issuer_cn} • até {mc.valid_to}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB B: Import .pfx / .p12 File */}
              {certSourceTab === "pfx" && (
                <>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handlePickCertificate}
                      className="btn-secondary flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs cursor-pointer truncate"
                    >
                      <FileKey2 className="w-3.5 h-3.5 text-[var(--accent-icon)] shrink-0" />
                      <span className="truncate">
                        {certPath ? certPath.split("\\").pop() : "Importar certificado A1 (.pfx / .p12)"}
                      </span>
                    </button>
                    {certPath && (
                      <button
                        type="button"
                        onClick={() => {
                          setCertPath("");
                          setCertPassword("");
                          if (certInfo?.source !== "windows_store") {
                            setCertInfo(null);
                            if (placementKind !== "drawn") setPlacementKind("drawn");
                          }
                        }}
                        title="Remover certificado"
                        className="btn-secondary p-2 rounded-xl text-muted hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {certPath && certInfo?.source !== "pfx_file" && (
                    <div className="space-y-2">
                      <div className="relative">
                        <input
                          type={showCertPwd ? "text" : "password"}
                          value={certPassword}
                          onChange={(e) => setCertPassword(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleValidateCertificate();
                          }}
                          placeholder="Senha do certificado (.pfx / .p12)"
                          className="field-input w-full pl-3 pr-9 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCertPwd((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-main cursor-pointer"
                        >
                          {showCertPwd ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={certLoading}
                        onClick={handleValidateCertificate}
                        className="btn-primary w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-xs cursor-pointer"
                      >
                        {certLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                        Validar certificado
                      </button>
                    </div>
                  )}
                </>
              )}

              {certInfo && (
                <div className="surface-subtle rounded-xl p-3 space-y-2 text-[11px]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-semibold text-main leading-tight break-words">
                      {certInfo.subject_cn}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCertInfo(null);
                        if (placementKind !== "drawn") setPlacementKind("drawn");
                      }}
                      title="Desmarcar certificado"
                      className="text-muted hover:text-red-600 cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="text-sub space-y-0.5">
                    <div>
                      Origem:{" "}
                      {certInfo.source === "windows_store"
                        ? "Certificado instalado no Windows"
                        : "Arquivo .pfx / .p12 importado"}
                    </div>
                    <div>Emissor: {certInfo.issuer_cn}</div>
                    <div>
                      Validade: {certInfo.valid_from} até {certInfo.valid_to}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <input
                      type="text"
                      value={certReason}
                      onChange={(e) => setCertReason(e.target.value)}
                      placeholder="Motivo"
                      className="field-input px-2 py-1 text-[11px]"
                    />
                    <input
                      type="text"
                      value={certLocation}
                      onChange={(e) => setCertLocation(e.target.value)}
                      placeholder="Local"
                      className="field-input px-2 py-1 text-[11px]"
                    />
                  </div>
                </div>
              )}

              {/* Placement visual style selector */}
              <div className="space-y-1.5 pt-1 border-t border-subtle">
                <div className="text-[11px] font-medium text-muted">
                  O que aplicar na área demarcada:
                </div>
                <div className="grid grid-cols-3 gap-1 text-[11px]">
                  {(
                    [
                      ["drawn", "Desenho"],
                      ["cert_seal", "Certificado"],
                      ["drawn_and_cert", "Ambos"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      disabled={id !== "drawn" && !certInfo}
                      onClick={() => setPlacementKind(id)}
                      className={`py-1.5 px-2 rounded-lg text-center cursor-pointer disabled:opacity-35 ${
                        placementKind === id ? "tab-btn-active" : "tab-btn"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 3. Page Scope Controls (Default for next box + Editable for Selected Demarcated Box!) */}
            <div className="surface-card rounded-2xl p-4 space-y-3">
              <div className="text-xs font-semibold text-main">
                {selectedPlacement
                  ? "Páginas da área selecionada"
                  : "Onde aplicar ao demarcar área"}
              </div>

              {(() => {
                const mode = selectedPlacement ? selectedPlacement.scopeMode : defaultScope;
                const custom = selectedPlacement
                  ? selectedPlacement.customPages
                  : defaultCustomPages;
                const origin = selectedPlacement ? selectedPlacement.originPage : pageNum;

                const setMode = (m: PageScopeMode) => {
                  setDefaultScope(m);
                  if (selectedPlacement) {
                    updatePlacementScope(selectedPlacement.id, { scopeMode: m });
                  }
                };
                const setCustom = (v: string) => {
                  setDefaultCustomPages(v);
                  if (selectedPlacement) {
                    updatePlacementScope(selectedPlacement.id, { customPages: v });
                  }
                };

                return (
                  <div className="space-y-2.5 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          ["current", `Somente pág. ${origin}`],
                          ["all", "Todas"],
                          ["custom", "Páginas específicas"],
                          ["last", "Última"],
                          ["first_last", "1ª e última"],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setMode(id)}
                          className={`px-2.5 py-1 rounded-full text-[11px] cursor-pointer ${
                            mode === id ? "tab-btn-active" : "tab-btn"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {mode === "custom" && (
                      <div className="space-y-1">
                        <label className="text-[11px] text-muted block">
                          Digite as páginas (ex.: 1, 3-5, 10):
                        </label>
                        <input
                          type="text"
                          value={custom}
                          onChange={(e) => setCustom(e.target.value)}
                          placeholder="1, 3-5, 10"
                          className="field-input w-full px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* List of demarcated areas */}
              {placements.length > 0 && (
                <div className="pt-2 border-t border-subtle space-y-1.5 max-h-36 overflow-y-auto">
                  <div className="flex items-center justify-between text-[11px] text-muted">
                    <span>
                      {placements.length} área(s) • {totalAppliedInstances} aplicação(ões)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPlacements([]);
                        setSelectedId(null);
                      }}
                      className="hover:text-red-600 cursor-pointer"
                    >
                      Limpar tudo
                    </button>
                  </div>
                  {placements.map((pl, idx) => (
                    <div
                      key={pl.id}
                      onClick={() => {
                        setSelectedId(pl.id);
                        jumpToPage(pl.originPage);
                      }}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] cursor-pointer ${
                        selectedPlacement?.id === pl.id
                          ? "option-card-active"
                          : "surface-subtle"
                      }`}
                    >
                      <span className="truncate text-main font-medium">
                        #{idx + 1} •{" "}
                        {describeScope(pl.scopeMode, pl.originPage, totalPages, pl.customPages)}
                      </span>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          removePlacement(pl.id);
                        }}
                        className="text-muted hover:text-red-600 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Final Save Buttons */}
              <div className="pt-2 border-t border-subtle flex flex-col gap-2">
                <button
                  type="button"
                  disabled={busy || (placements.length === 0 && !certInfo)}
                  onClick={() => handleSignAndSave(false)}
                  className="btn-primary w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs cursor-pointer"
                >
                  {busy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : certInfo ? (
                    <Award className="w-4 h-4" />
                  ) : (
                    <PenTool className="w-4 h-4" />
                  )}
                  {certInfo ? "Assinar com certificado e salvar" : "Assinar e salvar PDF"}
                </button>
                <button
                  type="button"
                  disabled={busy || (placements.length === 0 && !certInfo)}
                  onClick={() => handleSignAndSave(true)}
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

      {/* ==================== EXPANDED CENTERED SIGNATURE MODAL (BLURRED BACKDROP) ==================== */}
      {sigModalOpen && (
        <div
          onClick={() => setSigModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-elevated w-full max-w-3xl rounded-2xl shadow-2xl border border-[var(--border-strong)] overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-subtle flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-main">Desenhar assinatura</h2>
                <p className="text-xs text-sub">
                  Assine livremente com o mouse, touchpad ou caneta sobre a linha guia
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSigModalOpen(false)}
                className="btn-secondary p-2 rounded-xl cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Ink Color & Thickness Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted">Cor da tinta:</span>
                  {PEN_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setPenColor(c.hex)}
                      title={c.label}
                      className={`w-6 h-6 rounded-full border-2 transition cursor-pointer ${
                        penColor === c.hex
                          ? "border-orange-500 scale-110 ring-2 ring-orange-500/30"
                          : "border-zinc-300 dark:border-zinc-700"
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <span className="text-muted">Traço:</span>
                  {(
                    [
                      [2.2, "Fino"],
                      [3.5, "Médio"],
                      [5.5, "Forte"],
                    ] as const
                  ).map(([w, label]) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setPenWidth(w)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] cursor-pointer ${
                        penWidth === w ? "tab-btn-active" : "tab-btn"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Wide High-DPI Signature Canvas */}
              <div className="rounded-2xl border-2 border-[var(--border-strong)] bg-white overflow-hidden shadow-inner">
                <canvas
                  ref={modalCanvasRef}
                  width={760}
                  height={280}
                  onPointerDown={handleModalPointerDown}
                  onPointerMove={handleModalPointerMove}
                  onPointerUp={handleModalPointerUp}
                  onPointerCancel={handleModalPointerUp}
                  className="w-full h-[260px] block touch-none cursor-crosshair"
                />
              </div>

              {/* Footer Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={strokes.length === 0}
                    onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                    className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs disabled:opacity-35 cursor-pointer"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    Desfazer traço
                  </button>
                  <button
                    type="button"
                    disabled={strokes.length === 0}
                    onClick={() => setStrokes([])}
                    className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs disabled:opacity-35 cursor-pointer"
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    Limpar tudo
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSigModalOpen(false)}
                    className="btn-secondary px-4 py-2 rounded-xl text-xs cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={strokes.length === 0}
                    onClick={confirmModalSignature}
                    className="btn-primary inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs cursor-pointer disabled:opacity-45"
                  >
                    <Check className="w-4 h-4" />
                    Confirmar assinatura
                  </button>
                </div>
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
