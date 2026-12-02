import React, { useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  AlignLeft,
  AlignRight,
  Award,
  Ban,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileKey2,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Lock,
  Maximize2,
  MonitorCheck,
  Move,
  PenTool,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import type {
  CertificateInfo,
  FileEntryInfo,
  JobTelemetry,
  PdfVerifySignaturesResult,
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
  PdfImageLoupeLens,
  PdfZoomLoupeControls,
  type ImageLoupePoint,
} from "@/components/PdfZoomLoupe";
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
type CertPositionMode = "auto" | "custom" | "invisible";
type AppearanceGraphicMode = "text" | "draw" | "image" | "none";
type AppearanceTextAlign = "auto" | "left" | "right";

interface SignatureAppearanceConfig {
  graphicMode: AppearanceGraphicMode;
  showName: boolean;
  showDate: boolean;
  showLocation: boolean;
  showReason: boolean;
  showDistinguishedName: boolean;
  showLogo: boolean;
  logoImageDataUrl: string | null;
  logoOpacity: number;
  showLabels: boolean;
  textAlign: AppearanceTextAlign;
}

const CERT_PROFILES_STORAGE_KEY = "pandora_cert_profiles_v1";
const DEFAULT_CERT_REASON = "Documento assinado eletronicamente";
const DEFAULT_CERT_LOCATION = "Brasil";

/**
 * Default appearance for any new/unsaved signature:
 * - Graphic mode: Text
 * - All metadata checkboxes enabled EXCEPT background watermark/logo (showLogo: false)
 */
const DEFAULT_APPEARANCE: SignatureAppearanceConfig = {
  graphicMode: "text",
  showName: true,
  showDate: true,
  showLocation: true,
  showReason: true,
  showDistinguishedName: true,
  showLogo: false,
  logoImageDataUrl: null,
  logoOpacity: 0.18,
  showLabels: true,
  textAlign: "auto",
};

interface CertSignatureProfile {
  certKey: string;
  subjectCn: string;
  appearance: SignatureAppearanceConfig;
  drawnDataUrl: string | null;
  importedImgDataUrl: string | null;
  certReason: string;
  certLocation: string;
  certPositionMode: CertPositionMode;
  savedAt: string;
}

interface SessionSignatureEntry {
  id: string;
  signer: string;
  kindLabel: string;
  at: string;
  locked: boolean;
}

function getCertProfileKey(info: CertificateInfo): string {
  return (info.thumbprint_sha256 || info.thumbprint || info.subject_cn)
    .trim()
    .toUpperCase();
}

function loadAllCertProfiles(): Record<string, CertSignatureProfile> {
  try {
    const raw = localStorage.getItem(CERT_PROFILES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, CertSignatureProfile>;
    }
    return {};
  } catch {
    return {};
  }
}

function loadCertProfile(info: CertificateInfo): CertSignatureProfile | null {
  const all = loadAllCertProfiles();
  const key = getCertProfileKey(info);
  const found = all[key];
  if (!found) return null;
  return {
    ...found,
    appearance: { ...DEFAULT_APPEARANCE, ...(found.appearance ?? {}) },
  };
}

function persistCertProfile(profile: CertSignatureProfile): void {
  try {
    const all = loadAllCertProfiles();
    all[profile.certKey] = profile;
    localStorage.setItem(CERT_PROFILES_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function removeCertProfile(info: CertificateInfo): void {
  try {
    const all = loadAllCertProfiles();
    delete all[getCertProfileKey(info)];
    localStorage.setItem(CERT_PROFILES_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage errors gracefully
  }
}

/** Compact gov.br / ICP-Brasil standard corporate signature dimensions in PDF points (~6.0cm x 1.83cm, ratio ~3.27:1). */
const CERT_FIXED_PT_W = 170;
const CERT_FIXED_PT_H = 52;
/** Corporate right & bottom margins keeping the auto-placed seal cleanly above standard A4 footers ("Página 1 de X"). */
const CERT_AUTO_MARGIN_RIGHT_PT = 32;
const CERT_AUTO_MARGIN_BOTTOM_PT = 40;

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
  /** True when automatically positioned at bottom-right (tracks page scope & fixed corporate dimensions). */
  isAutoCert?: boolean;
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

/** Formats timestamp matching Adobe Acrobat digital signature style: `2026.11.28 14:40:21 -03'00'`. */
function formatAdobeSignatureDate(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  const tzMin = -date.getTimezoneOffset();
  const sign = tzMin >= 0 ? "+" : "-";
  const absTz = Math.abs(tzMin);
  const tzH = pad(Math.floor(absTz / 60));
  const tzM = pad(absTz % 60);
  return `${yyyy}.${mm}.${dd} ${hh}:${min}:${ss} ${sign}${tzH}'${tzM}'`;
}

/** Extracts clean display name from ICP-Brasil CN (`MARIA SILVA:12345678900` -> `MARIA SILVA`). */
function extractCleanCertName(subjectCn: string): string {
  const idx = subjectCn.indexOf(":");
  if (idx > 2 && /^\d{8,14}$/.test(subjectCn.slice(idx + 1).trim())) {
    return subjectCn.slice(0, idx).trim();
  }
  return subjectCn.trim();
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

/** Draws a subtle Adobe-inspired corporate digital seal watermark (when `showLogo` is enabled without custom image). */
function drawCorporateWatermark(
  ctx: CanvasRenderingContext2D,
  cx: number,
  h: number,
  opacity: number
) {
  ctx.save();
  const alpha = Math.max(0.05, Math.min(1, opacity));
  const cy = h * 0.5;
  const r = h * 0.39;
  ctx.strokeStyle = `rgba(180, 62, 42, ${(alpha * 0.72).toFixed(3)})`;
  ctx.fillStyle = `rgba(180, 62, 42, ${(alpha * 0.32).toFixed(3)})`;
  ctx.lineWidth = 10;

  // Stylized shield / verification emblem
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r * 0.82, cy - r * 0.58);
  ctx.lineTo(cx + r * 0.72, cy + r * 0.28);
  ctx.quadraticCurveTo(cx + r * 0.42, cy + r * 0.82, cx, cy + r);
  ctx.quadraticCurveTo(cx - r * 0.42, cy + r * 0.82, cx - r * 0.72, cy + r * 0.28);
  ctx.lineTo(cx - r * 0.82, cy - r * 0.58);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Checkmark inside shield
  ctx.lineWidth = 14;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.34, cy + r * 0.02);
  ctx.lineTo(cx - r * 0.06, cy + r * 0.32);
  ctx.lineTo(cx + r * 0.38, cy - r * 0.26);
  ctx.stroke();
  ctx.restore();
}

/**
 * Generates a crisp, 100%-transparent Adobe-style corporate digital signature PNG (`1080 x 330`).
 * Supports all 4 graphic modes (Texto, Desenhar, Imagem, Nenhum), optional watermark logo,
 * configurable fields (Nome, Data, Localização, Motivo, Nome distinto, Etiquetas), dynamic column
 * spacing for maximum readability, and text alignment.
 */
async function buildCorporateSignaturePng(
  cert: CertificateInfo,
  appearance: SignatureAppearanceConfig,
  drawnDataUrl: string | null,
  importedImgDataUrl: string | null,
  reason: string,
  location: string
): Promise<string> {
  const W = 1080;
  const H = 330;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return drawnDataUrl ?? "";

  // 100% transparent background — blends cleanly over letterheads, contracts & slides
  ctx.clearRect(0, 0, W, H);

  const cleanName = extractCleanCertName(cert.subject_cn);
  const graphicSrc =
    appearance.graphicMode === "draw"
      ? drawnDataUrl
      : appearance.graphicMode === "image"
      ? importedImgDataUrl ?? drawnDataUrl
      : null;

  const hasLeftColumn =
    appearance.graphicMode === "text" ||
    ((appearance.graphicMode === "draw" || appearance.graphicMode === "image") && Boolean(graphicSrc));

  const padX = 14;
  const padY = 12;
  const leftColMaxW = hasLeftColumn ? Math.round(W * 0.43) : 0;
  let effectiveLeftW = leftColMaxW;
  const gap = hasLeftColumn ? 20 : 0;

  // Pre-measure left column width in "text" mode so right column sits close & spacious (no awkward dead gap!)
  let displayLines: string[] = [];
  let leftFontSize = 78;
  if (appearance.graphicMode === "text") {
    const words = cleanName.split(/\s+/).filter(Boolean);
    if (words.length <= 3) {
      displayLines = words;
    } else {
      const mid = Math.ceil(words.length / 2);
      const firstHalf = words.slice(0, mid);
      const secondHalf = words.slice(mid);
      displayLines = [
        firstHalf[0],
        firstHalf.slice(1).join(" "),
        secondHalf.join(" "),
      ].filter(Boolean);
    }

    leftFontSize = displayLines.length <= 2 ? 80 : 68;
    while (leftFontSize > 32) {
      ctx.font = `400 ${leftFontSize}px 'Segoe UI', Arial, sans-serif`;
      const widest = Math.max(...displayLines.map((l) => ctx.measureText(l).width), 1);
      const totalH = displayLines.length * (leftFontSize * 1.14);
      if (widest <= leftColMaxW - 8 && totalH <= H - padY * 2) break;
      leftFontSize -= 3;
    }
    ctx.font = `400 ${leftFontSize}px 'Segoe UI', Arial, sans-serif`;
    const actualWidest = Math.max(...displayLines.map((l) => ctx.measureText(l).width), 1);
    effectiveLeftW = Math.min(leftColMaxW, Math.max(200, Math.ceil(actualWidest) + 12));
  }

  if (appearance.showLogo) {
    const wmCenter = hasLeftColumn ? padX + effectiveLeftW + gap * 0.5 : W * 0.5;
    const logoAlpha = Math.max(0.05, Math.min(1, appearance.logoOpacity ?? 0.18));
    if (appearance.logoImageDataUrl) {
      try {
        const logoImg = await new Promise<HTMLImageElement>((resolve, reject) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.onerror = reject;
          i.src = appearance.logoImageDataUrl!;
        });
        const maxW = W * 0.44;
        const maxH = H * 0.86;
        const ratio = Math.min(
          maxW / Math.max(1, logoImg.naturalWidth || logoImg.width),
          maxH / Math.max(1, logoImg.naturalHeight || logoImg.height)
        );
        const dw = (logoImg.naturalWidth || logoImg.width) * ratio;
        const dh = (logoImg.naturalHeight || logoImg.height) * ratio;
        ctx.save();
        ctx.globalAlpha = logoAlpha;
        ctx.drawImage(logoImg, wmCenter - dw / 2, (H - dh) / 2, dw, dh);
        ctx.restore();
      } catch {
        drawCorporateWatermark(ctx, wmCenter, H, logoAlpha);
      }
    } else {
      drawCorporateWatermark(ctx, wmCenter, H, logoAlpha);
    }
  }

  // --- LEFT COLUMN: Formal Display Name, Drawn Signature, or Imported Image ---
  if (appearance.graphicMode === "text") {
    const lineH = leftFontSize * 1.14;
    const blockH = displayLines.length * lineH;
    let y = (H - blockH) / 2 + leftFontSize * 0.84;
    ctx.textAlign = "left";
    ctx.fillStyle = "#111827";
    ctx.font = `400 ${leftFontSize}px 'Segoe UI', Arial, sans-serif`;
    for (const line of displayLines) {
      ctx.fillText(line, padX, y, effectiveLeftW);
      y += lineH;
    }
  } else if (graphicSrc) {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = graphicSrc;
      });
      const boxW = effectiveLeftW - padX * 0.5;
      const boxH = H - padY * 2;
      const scale = Math.min(boxW / Math.max(1, img.width), boxH / Math.max(1, img.height));
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, padX + (boxW - dw) / 2, padY + (boxH - dh) / 2, dw, dh);
    } catch {
      // Skip broken graphic gracefully
    }
  }

  // --- RIGHT COLUMN: Structured Formal Corporate Metadata ---
  const rightX = padX + effectiveLeftW + gap;
  const rightW = W - rightX - padX;
  const entries: string[] = [];

  if (appearance.showName) {
    entries.push(
      appearance.showLabels
        ? `Assinado de forma digital por ${cleanName}`
        : cleanName
    );
  }
  if (appearance.showDistinguishedName) {
    const dn = `CN=${cert.subject_cn}, Emissor=${cert.issuer_cn}`;
    entries.push(appearance.showLabels ? `DN: ${dn}` : dn);
  }
  if (appearance.showReason && reason.trim()) {
    entries.push(appearance.showLabels ? `Motivo: ${reason.trim()}` : reason.trim());
  }
  if (appearance.showLocation && location.trim()) {
    entries.push(appearance.showLabels ? `Local: ${location.trim()}` : location.trim());
  }
  if (appearance.showDate) {
    const dt = formatAdobeSignatureDate();
    entries.push(appearance.showLabels ? `Data: ${dt}` : dt);
  }

  // Guarantee at least name + date if user unchecked everything
  if (entries.length === 0) {
    entries.push(cleanName);
  }

  // Auto-fit font size so all wrapped lines fit cleanly with generous legibility
  let metaSize = hasLeftColumn ? 42 : 48;
  let wrappedAll: string[] = [];
  while (metaSize >= 20) {
    ctx.font = `400 ${metaSize}px 'Segoe UI', Arial, sans-serif`;
    const candidate: string[] = [];
    for (const entry of entries) {
      candidate.push(...wrapCanvasText(ctx, entry, rightW));
    }
    const lineH = metaSize * 1.24;
    if (candidate.length * lineH <= H - padY * 2) {
      wrappedAll = candidate;
      break;
    }
    metaSize -= 2;
    wrappedAll = candidate;
  }

  const lineH = metaSize * 1.24;
  const totalH = wrappedAll.length * lineH;
  let drawY = Math.max(padY + metaSize * 0.85, (H - totalH) / 2 + metaSize * 0.85);
  const effectiveAlign = appearance.textAlign === "right" ? "right" : "left";
  const anchorX = effectiveAlign === "right" ? rightX + rightW : rightX;

  ctx.textAlign = effectiveAlign;
  ctx.fillStyle = "#111827";
  ctx.font = `400 ${metaSize}px 'Segoe UI', Arial, sans-serif`;
  for (const line of wrappedAll) {
    ctx.fillText(line, anchorX, drawY, rightW);
    drawY += lineH;
  }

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
  const [loupeEnabled, setLoupeEnabled] = useState(false);
  const [loupePoint, setLoupePoint] = useState<ImageLoupePoint | null>(null);
  const [pageImg, setPageImg] = useState<string | null>(null);
  const [pagePts, setPagePts] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [loadingPage, setLoadingPage] = useState(false);

  // Drawn / imported signature state
  const [strokes, setStrokes] = useState<StrokePath[]>([]);
  const [penColor, setPenColor] = useState(PEN_COLORS[0].hex);
  const [penWidth, setPenWidth] = useState(3.5);
  const [sigDataUrl, setSigDataUrl] = useState<string | null>(null);
  const [importedImgDataUrl, setImportedImgDataUrl] = useState<string | null>(null);
  const [sigModalOpen, setSigModalOpen] = useState(false);
  const modalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inlineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStrokeRef = useRef<StrokePath | null>(null);

  // Corporate Adobe-style appearance configuration (fresh default on startup; per-cert profile loaded when selected)
  const [appearance, setAppearance] = useState<SignatureAppearanceConfig>(() => ({
    ...DEFAULT_APPEARANCE,
  }));
  const [appearanceModalOpen, setAppearanceModalOpen] = useState(false);
  const [appearanceDraft, setAppearanceDraft] = useState<SignatureAppearanceConfig>(appearance);
  const [appearanceDraftPreviewUrl, setAppearanceDraftPreviewUrl] = useState<string>("");
  const [liveCertSealUrl, setLiveCertSealUrl] = useState<string>("");

  // Per-certificate saved local profile state
  const [certProfilesVersion, setCertProfilesVersion] = useState(0);
  const [saveProfileOnSign, setSaveProfileOnSign] = useState(false);
  const [loadedProfileForCert, setLoadedProfileForCert] = useState(false);
  const savedProfileKeys = useMemo(
    () => new Set(Object.keys(loadAllCertProfiles())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [certProfilesVersion]
  );

  // Chained multi-signature session state (sign multiple times with different signers without saving & reopening)
  const [workingPdfPath, setWorkingPdfPath] = useState<string | null>(null);
  const [sessionSignatures, setSessionSignatures] = useState<SessionSignatureEntry[]>([]);
  const [lastSignedLocked, setLastSignedLocked] = useState(false);
  const [docLockInfo, setDocLockInfo] = useState<{
    locked: boolean;
    signatureCount: number;
    lockedBy: string | null;
    lockPolicy: string | null;
  }>({ locked: false, signatureCount: 0, lockedBy: null, lockPolicy: null });
  const [existingVerify, setExistingVerify] = useState<PdfVerifySignaturesResult | null>(null);
  const effectivePdfPath = workingPdfPath ?? activeFile?.path ?? null;

  // Digital certificate (.pfx / .p12) state
  const [certPath, setCertPath] = useState<string>("");
  const [certPassword, setCertPassword] = useState<string>("");
  const [showCertPwd, setShowCertPwd] = useState(false);
  const [certInfo, setCertInfo] = useState<CertificateInfo | null>(null);
  const [certLoading, setCertLoading] = useState(false);
  const [certReason, setCertReason] = useState(DEFAULT_CERT_REASON);
  const [certLocation, setCertLocation] = useState(DEFAULT_CERT_LOCATION);
  const [lockDocument, setLockDocument] = useState(false);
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

  // Placement mode, positioning mode (auto bottom-right vs custom), & default page scope
  const [placementKind, setPlacementKind] = useState<SignPlacementKind>("drawn");
  const [certPositionMode, setCertPositionMode] = useState<CertPositionMode>("auto");
  const [defaultScope, setDefaultScope] = useState<PageScopeMode>("current");
  const [defaultCustomPages, setDefaultCustomPages] = useState("1");

  // Demarcated areas + live drag marquee + drag-to-move existing signature box
  const [placements, setPlacements] = useState<SignPlacement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [moveDrag, setMoveDrag] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  // Compute compact gov.br-standard fixed dimensions normalized to current PDF page
  // Automatically distributes up to 3 signers per row so co-signatures stay neat above footers.
  const getCorporateFixedRect = (
    pts: { width: number; height: number } = pagePts
  ) => {
    const pw = Math.max(200, pts.width);
    const ph = Math.max(200, pts.height);
    const wNorm = Math.min(0.36, Math.max(0.18, CERT_FIXED_PT_W / pw));
    const actualPtW = wNorm * pw;
    const actualPtH = actualPtW * (CERT_FIXED_PT_H / CERT_FIXED_PT_W);
    const hNorm = Math.min(0.24, Math.max(0.045, actualPtH / ph));
    const marginX = Math.min(0.07, CERT_AUTO_MARGIN_RIGHT_PT / pw);
    const marginY = Math.min(0.09, CERT_AUTO_MARGIN_BOTTOM_PT / ph);
    const slot = sessionSignatures.length;
    const col = slot % 3;
    const row = Math.floor(slot / 3);
    const gapX = 0.02;
    const gapY = 0.016;
    const autoX = Math.max(0.02, 1 - wNorm - marginX - col * (wNorm + gapX));
    const autoY = Math.max(0.02, 1 - hNorm - marginY - row * (hNorm + gapY));
    return { wNorm, hNorm, autoX, autoY };
  };

  // Job state
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reset multi-signature session whenever the user picks a brand-new original PDF or clears the queue
  useEffect(() => {
    setWorkingPdfPath(null);
    setSessionSignatures([]);
    setLastSignedLocked(false);
  }, [activeFile?.path]);

  // Load PDF whenever effectivePdfPath changes (initial file OR chained co-signed PDF!)
  useEffect(() => {
    let cancelled = false;
    let loaded: pdfjsLib.PDFDocumentProxy | null = null;
    async function load() {
      if (!effectivePdfPath) {
        setPdfDoc(null);
        setPageImg(null);
        setTotalPages(0);
        setPlacements([]);
        setSelectedId(null);
        setDocLockInfo({ locked: false, signatureCount: 0, lockedBy: null, lockPolicy: null });
        setExistingVerify(null);
        return;
      }
      setLoadingPage(true);
      setError(null);
      setJob(null);
      setPlacements([]);
      setSelectedId(null);
      setPageNum(1);
      setPageInput("1");
      setExistingVerify(null);
      try {
        const [b64, inspectRes] = await Promise.all([
          api.readFileBase64(effectivePdfPath),
          api.pdfInspect(effectivePdfPath).catch(() => null),
        ]);
        if (cancelled) return;
        if (inspectRes) {
          setDocLockInfo({
            locked: Boolean(inspectRes.signature_locked),
            signatureCount: inspectRes.signature_count ?? 0,
            lockedBy: inspectRes.locked_by ?? null,
            lockPolicy: inspectRes.lock_policy ?? null,
          });
          if ((inspectRes.signature_count ?? 0) > 0) {
            api
              .pdfVerifySignatures(effectivePdfPath)
              .then((v) => {
                if (!cancelled) setExistingVerify(v);
              })
              .catch(() => {});
          }
        } else {
          setDocLockInfo({ locked: false, signatureCount: 0, lockedBy: null, lockPolicy: null });
        }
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
  }, [effectivePdfPath]);

  // Render active page at crisp scale (including existing /FT /Sig appearance streams)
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

  // Keep live corporate transparent seal preview updated whenever cert / appearance / metadata changes
  useEffect(() => {
    let cancelled = false;
    async function refreshLiveSeal() {
      if (!certInfo) {
        setLiveCertSealUrl("");
        return;
      }
      const png = await buildCorporateSignaturePng(
        certInfo,
        appearance,
        sigDataUrl,
        importedImgDataUrl,
        certReason,
        certLocation
      );
      if (cancelled) return;
      setLiveCertSealUrl(png);
      // Live-update existing certificate placements on the page so changes reflect immediately!
      setPlacements((prev) =>
        prev.map((p) =>
          p.kind === "cert_seal" || p.kind === "drawn_and_cert"
            ? { ...p, previewImageUrl: png }
            : p
        )
      );
    }
    refreshLiveSeal();
    return () => {
      cancelled = true;
    };
  }, [certInfo, appearance, sigDataUrl, importedImgDataUrl, certReason, certLocation]);

  // Auto-place standardized fixed-size corporate signature at bottom-right when a certificate is selected in "auto" mode!
  useEffect(() => {
    if (!certInfo || !activeFile || totalPages === 0 || !liveCertSealUrl || docLockInfo.locked) return;
    if (certPositionMode !== "auto") return;

    const { wNorm, hNorm, autoX, autoY } = getCorporateFixedRect(pagePts);
    setPlacements((prev) => {
      const existingAuto = prev.find((p) => p.isAutoCert);
      if (existingAuto) {
        return prev.map((p) =>
          p.isAutoCert
            ? {
                ...p,
                xNorm: autoX,
                yNorm: autoY,
                wNorm,
                hNorm,
                previewImageUrl: liveCertSealUrl,
              }
            : p
        );
      }
      const hasAnyCertPlacement = prev.some(
        (p) => p.kind === "cert_seal" || p.kind === "drawn_and_cert"
      );
      if (hasAnyCertPlacement) return prev;

      const autoId = `sig_auto_${Date.now()}`;
      setSelectedId(autoId);
      return [
        ...prev,
        {
          id: autoId,
          originPage: pageNum,
          xNorm: autoX,
          yNorm: autoY,
          wNorm,
          hNorm,
          kind: "cert_seal",
          previewImageUrl: liveCertSealUrl,
          scopeMode: defaultScope,
          customPages: defaultCustomPages || String(pageNum),
          isAutoCert: true,
        },
      ];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [certInfo?.thumbprint, activeFile?.path, totalPages, liveCertSealUrl, certPositionMode, pagePts.width, pagePts.height, docLockInfo.locked]);

  // Keep appearance modal draft preview live
  useEffect(() => {
    if (!appearanceModalOpen || !certInfo) return;
    let cancelled = false;
    buildCorporateSignaturePng(
      certInfo,
      appearanceDraft,
      sigDataUrl,
      importedImgDataUrl,
      certReason,
      certLocation
    ).then((url) => {
      if (!cancelled) setAppearanceDraftPreviewUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [
    appearanceModalOpen,
    appearanceDraft,
    certInfo,
    sigDataUrl,
    importedImgDataUrl,
    certReason,
    certLocation,
  ]);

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

  const handleImportSignatureImage = async (forAppearanceModal = false) => {
    const picked = await pickFiles({
      multiple: false,
      title: "Selecionar imagem da assinatura (PNG/JPG)",
      filters: [{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (!picked[0]) return;
    try {
      const b64 = await api.readFileBase64(picked[0]);
      const ext = picked[0].toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      const dataUrl = `data:${ext};base64,${b64}`;
      setImportedImgDataUrl(dataUrl);
      if (!forAppearanceModal) {
        setSigDataUrl(dataUrl);
        setStrokes([]);
      } else {
        setAppearanceDraft((prev) => ({ ...prev, graphicMode: "image" }));
      }
      pushToast({
        kind: "success",
        title: "Imagem importada",
        subtitle: "Imagem pronta para uso na assinatura.",
      });
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  const openAppearanceModal = () => {
    setAppearanceDraft({ ...appearance });
    setAppearanceModalOpen(true);
  };

  const handleImportLogoImage = async () => {
    try {
      const picked = await pickFiles({
        multiple: false,
        title: "Importar imagem de logotipo para a assinatura (PNG/JPG/WebP)",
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
      setAppearanceDraft((prev) => ({
        ...prev,
        showLogo: true,
        logoImageDataUrl: dataUrl,
      }));
      pushToast({
        kind: "success",
        title: "Logotipo importado",
        subtitle: "Ajuste a opacidade abaixo para visualizar em tempo real.",
      });
    } catch (e) {
      setError(extractErrorMessage(e));
    }
  };

  const saveProfileForCurrentCert = (
    overrideAppearance?: SignatureAppearanceConfig
  ) => {
    if (!certInfo) return;
    const nextAppearance = overrideAppearance ?? appearance;
    persistCertProfile({
      certKey: getCertProfileKey(certInfo),
      subjectCn: certInfo.subject_cn,
      appearance: { ...nextAppearance },
      drawnDataUrl: sigDataUrl,
      importedImgDataUrl,
      certReason,
      certLocation,
      certPositionMode,
      savedAt: new Date().toISOString(),
    });
    setLoadedProfileForCert(true);
    setCertProfilesVersion((v) => v + 1);
  };

  const applySelectedCertificate = (info: CertificateInfo, sourceLabel: string) => {
    const saved = loadCertProfile(info);
    setCertInfo(info);
    setPlacementKind("cert_seal");

    if (saved) {
      setAppearance({ ...DEFAULT_APPEARANCE, ...saved.appearance });
      setStrokes([]);
      setSigDataUrl(saved.drawnDataUrl ?? null);
      setImportedImgDataUrl(saved.importedImgDataUrl ?? null);
      setCertReason(saved.certReason || DEFAULT_CERT_REASON);
      setCertLocation(saved.certLocation || DEFAULT_CERT_LOCATION);
      setCertPositionMode(saved.certPositionMode ?? "auto");
      setLoadedProfileForCert(true);
      setSaveProfileOnSign(true);
      pushToast({
        kind: "success",
        title: "Configuração salva carregada",
        subtitle: info.subject_cn,
      });
    } else {
      // Fresh new certificate: default to Text + all metadata enabled EXCEPT watermark logo
      setAppearance({ ...DEFAULT_APPEARANCE });
      setCertReason(DEFAULT_CERT_REASON);
      setCertLocation(DEFAULT_CERT_LOCATION);
      setCertPositionMode("auto");
      if (loadedProfileForCert) {
        // Avoid leaking a previous signer's saved drawing onto a different certificate
        setStrokes([]);
        setSigDataUrl(null);
        setImportedImgDataUrl(null);
      }
      setLoadedProfileForCert(false);
      setSaveProfileOnSign(false);
      pushToast({
        kind: "success",
        title: sourceLabel,
        subtitle: info.subject_cn,
      });
    }
  };

  const handleResetSavedCertProfile = () => {
    if (!certInfo) return;
    removeCertProfile(certInfo);
    setAppearance({ ...DEFAULT_APPEARANCE });
    setCertReason(DEFAULT_CERT_REASON);
    setCertLocation(DEFAULT_CERT_LOCATION);
    setCertPositionMode("auto");
    setLoadedProfileForCert(false);
    setSaveProfileOnSign(false);
    setCertProfilesVersion((v) => v + 1);
    pushToast({
      kind: "info",
      title: "Configuração padrão restaurada",
      subtitle: certInfo.subject_cn,
    });
  };

  const saveAppearanceModal = () => {
    setAppearance({ ...appearanceDraft });
    if (certInfo) {
      if (saveProfileOnSign) {
        saveProfileForCurrentCert(appearanceDraft);
      } else if (loadedProfileForCert) {
        removeCertProfile(certInfo);
        setLoadedProfileForCert(false);
        setCertProfilesVersion((v) => v + 1);
      }
    }
    setAppearanceModalOpen(false);
  };

  const applyAutoBottomRight = () => {
    setCertPositionMode("auto");
    if (!certInfo || !liveCertSealUrl) return;
    const { wNorm, hNorm, autoX, autoY } = getCorporateFixedRect(pagePts);
    setPlacements((prev) => {
      const existing = prev.find((p) => p.kind === "cert_seal" || p.kind === "drawn_and_cert");
      if (existing) {
        setSelectedId(existing.id);
        return prev.map((p) =>
          p.id === existing.id
            ? {
                ...p,
                originPage: pageNum,
                xNorm: autoX,
                yNorm: autoY,
                wNorm,
                hNorm,
                previewImageUrl: liveCertSealUrl,
                isAutoCert: true,
              }
            : p
        );
      }
      const autoId = `sig_auto_${Date.now()}`;
      setSelectedId(autoId);
      return [
        ...prev,
        {
          id: autoId,
          originPage: pageNum,
          xNorm: autoX,
          yNorm: autoY,
          wNorm,
          hNorm,
          kind: "cert_seal",
          previewImageUrl: liveCertSealUrl,
          scopeMode: defaultScope,
          customPages: defaultCustomPages || String(pageNum),
          isAutoCert: true,
        },
      ];
    });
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
      applySelectedCertificate(info, "Certificado digital validado");
    } catch (e) {
      setCertInfo(null);
      setError(extractErrorMessage(e));
    } finally {
      setCertLoading(false);
    }
  };

  // Interactive Click & Drag area demarcation + drag-to-reposition directly on the PDF page
  const getStageNorm = (clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (clientY - r.top) / r.height)),
    };
  };

  const isCertSigningMode = Boolean(certInfo) && placementKind !== "drawn";

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || docLockInfo.locked) return;
    if (isCertSigningMode && certPositionMode === "invisible") return;

    if (isCertSigningMode && certInfo) {
      // Corporate digital certificate mode: ALWAYS uses standardized Adobe fixed dimensions!
      // Clicking anywhere on the page places (or moves) the standardized seal right there.
      setError(null);
      const pt = getStageNorm(e.clientX, e.clientY);
      const { wNorm, hNorm } = getCorporateFixedRect(pagePts);
      const x = Math.max(0.01, Math.min(1 - wNorm - 0.01, pt.x - wNorm / 2));
      const y = Math.max(0.01, Math.min(1 - hNorm - 0.01, pt.y - hNorm / 2));
      setCertPositionMode("custom");

      const placeCert = async () => {
        const sealUrl =
          liveCertSealUrl ||
          (await buildCorporateSignaturePng(
            certInfo,
            appearance,
            sigDataUrl,
            importedImgDataUrl,
            certReason,
            certLocation
          ));
        setPlacements((prev) => {
          // Move existing certificate placement if there is already one on this page, or add a new one
          const existing = prev.find(
            (p) => (p.kind === "cert_seal" || p.kind === "drawn_and_cert") && p.isAutoCert
          );
          if (existing) {
            setSelectedId(existing.id);
            return prev.map((p) =>
              p.id === existing.id
                ? {
                    ...p,
                    originPage: pageNum,
                    xNorm: x,
                    yNorm: y,
                    wNorm,
                    hNorm,
                    previewImageUrl: sealUrl,
                    isAutoCert: false,
                  }
                : p
            );
          }
          const id = `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          setSelectedId(id);
          return [
            ...prev,
            {
              id,
              originPage: pageNum,
              xNorm: x,
              yNorm: y,
              wNorm,
              hNorm,
              kind: "cert_seal",
              previewImageUrl: sealUrl,
              scopeMode: defaultScope,
              customPages: defaultCustomPages || String(pageNum),
              isAutoCert: false,
            },
          ];
        });
      };
      void placeCert();
      return;
    }

    // Drawn-only signature mode (without certificate): freehand area demarcation
    if (placementKind === "drawn" && !sigDataUrl) {
      setError("Desenhe (clique em Expandir) ou importe sua assinatura antes de demarcar a área no PDF.");
      return;
    }
    if ((placementKind === "cert_seal" || placementKind === "drawn_and_cert") && !certInfo) {
      setError("Selecione ou valide um certificado digital antes de demarcar a assinatura.");
      return;
    }

    setError(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getStageNorm(e.clientX, e.clientY);
    setDragBox({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (moveDrag) {
      const pt = getStageNorm(e.clientX, e.clientY);
      setPlacements((prev) =>
        prev.map((p) => {
          if (p.id !== moveDrag.id) return p;
          const nx = Math.max(0.005, Math.min(1 - p.wNorm - 0.005, pt.x - moveDrag.offsetX));
          const ny = Math.max(0.005, Math.min(1 - p.hNorm - 0.005, pt.y - moveDrag.offsetY));
          return { ...p, xNorm: nx, yNorm: ny, isAutoCert: false };
        })
      );
      return;
    }
    if (!dragBox) return;
    const pt = getStageNorm(e.clientX, e.clientY);
    setDragBox((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
  };

  const handleStagePointerUp = async () => {
    if (moveDrag) {
      setMoveDrag(null);
      return;
    }
    if (!dragBox) return;
    const box = dragBox;
    setDragBox(null);

    let x = Math.min(box.startX, box.curX);
    let y = Math.min(box.startY, box.curY);
    let w = Math.abs(box.curX - box.startX);
    let h = Math.abs(box.curY - box.startY);

    // If user performed a simple click instead of dragging, place a clean default rectangle centered on the click
    if (w < 0.025 && h < 0.015) {
      w = 0.28;
      h = 0.095;
      x = Math.max(0, Math.min(1 - w, box.startX - w / 2));
      y = Math.max(0, Math.min(1 - h, box.startY - h / 2));
    } else {
      w = Math.max(0.06, Math.min(1 - x, w));
      h = Math.max(0.03, Math.min(1 - y, h));
    }

    const previewUrl = sigDataUrl ?? "";
    const id = `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nextItem: SignPlacement = {
      id,
      originPage: pageNum,
      xNorm: x,
      yNorm: y,
      wNorm: w,
      hNorm: h,
      kind: "drawn",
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

  const handleSignAndSave = async () => {
    if (!activeFile || !effectivePdfPath) return;
    if (docLockInfo.locked) {
      setError(
        `Este PDF já está bloqueado por assinatura digital${
          docLockInfo.lockedBy ? ` de ${docLockInfo.lockedBy}` : ""
        }. Nenhuma nova assinatura ou alteração é permitida.`
      );
      return;
    }
    if (placements.length === 0 && !certInfo) {
      setError("Demarque ao menos uma área de assinatura no PDF ou valide um certificado digital.");
      return;
    }

    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const isInvisibleCertSign = Boolean(certInfo && isCertSigningMode && certPositionMode === "invisible");
      let effectivePlacements = isInvisibleCertSign ? [] : placements;

      // Safety net: if signing with a certificate visually (auto/custom) and user has no demarcated area yet,
      // automatically place the standardized gov.br-sized corporate signature at bottom-right!
      if (!isInvisibleCertSign && effectivePlacements.length === 0 && certInfo) {
        const sealUrl =
          liveCertSealUrl ||
          (await buildCorporateSignaturePng(
            certInfo,
            appearance,
            sigDataUrl,
            importedImgDataUrl,
            certReason,
            certLocation
          ));
        const { wNorm, hNorm, autoX, autoY } = getCorporateFixedRect(pagePts);
        effectivePlacements = [
          {
            id: `sig_auto_submit_${Date.now()}`,
            originPage: pageNum,
            xNorm: autoX,
            yNorm: autoY,
            wNorm,
            hNorm,
            kind: "cert_seal",
            previewImageUrl: sealUrl,
            scopeMode: defaultScope,
            customPages: defaultCustomPages || String(pageNum),
            isAutoCert: true,
          },
        ];
      }

      const expandedOverlays: PdfVisualOverlay[] = [];
      for (const pl of effectivePlacements) {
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
      const willLock = Boolean(certInfo && lockDocument);
      const res = await api.pdfSignDocument({
        inputPath: effectivePdfPath,
        overlays: expandedOverlays,
        certPath: certInfo && !isMachineCert ? certPath : null,
        certPassword: certInfo && !isMachineCert ? certPassword : null,
        certThumbprint: isMachineCert ? certInfo?.thumbprint ?? null : null,
        reason: certInfo ? certReason : null,
        location: certInfo ? certLocation : null,
        lockDocument: willLock,
        outputPath: null,
      });

      // Optionally persist per-certificate local profile if requested by the user
      if (certInfo && saveProfileOnSign) {
        saveProfileForCurrentCert();
      }

      const signerLabel = certInfo
        ? certInfo.subject_cn.split(":")[0].trim()
        : "Assinatura visual";
      const nextCount = sessionSignatures.length + 1;
      setSessionSignatures((prev) => [
        ...prev,
        {
          id: `ss_${Date.now()}`,
          signer: signerLabel,
          kindLabel: certInfo
            ? isInvisibleCertSign
              ? "Certificado digital (invisível)"
              : "Certificado digital"
            : "Desenho / Imagem",
          at: new Date().toLocaleTimeString("pt-BR", {
            hour: "2-digit",
            minute: "2-digit",
          }),
          locked: willLock,
        },
      ]);
      setLastSignedLocked(willLock);

      const enrichedRes: JobTelemetry =
        nextCount > 1
          ? {
              ...res,
              title: `PDF assinado (${nextCount} assinaturas aplicadas)`,
            }
          : res;
      setJob(enrichedRes);
      pushJobToast(enrichedRes);
      onJobDone();
    } catch (e) {
      const msg = extractErrorMessage(e);
      setError(msg);
      pushToast({ kind: "error", title: "Erro ao assinar PDF", subtitle: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleContinueCoSign = () => {
    const signedOutput = job?.output_files?.[0];
    if (!signedOutput) return;
    setWorkingPdfPath(signedOutput);
    setJob(null);
    setError(null);
    setPlacements([]);
    setSelectedId(null);
    setLockDocument(false);
    // Clear previous signer's certificate & drawing so the next signer starts clean
    setCertInfo(null);
    setCertPath("");
    setCertPassword("");
    setLoadedProfileForCert(false);
    setSaveProfileOnSign(false);
    setStrokes([]);
    setSigDataUrl(null);
    setImportedImgDataUrl(null);
    setAppearance({ ...DEFAULT_APPEARANCE });
    setCertReason(DEFAULT_CERT_REASON);
    setCertLocation(DEFAULT_CERT_LOCATION);
    setCertPositionMode("auto");
    setPlacementKind("drawn");
    pushToast({
      kind: "info",
      title: "Pronto para a próxima assinatura",
      subtitle: "Selecione o próximo certificado ou desenho e posicione no PDF.",
    });
  };

  const handleDownloadCurrentWorkingPdf = async () => {
    if (!workingPdfPath) return;
    try {
      const name = workingPdfPath.split(/[\\/]/).pop() ?? "documento_assinado.pdf";
      const dest = await pickSaveFile({
        title: `Baixar ${name}`,
        defaultPath: name,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!dest) return;
      await api.copyFileTo(workingPdfPath, dest);
      pushToast({
        kind: "success",
        title: "Download concluído",
        subtitle: dest.split(/[\\/]/).pop(),
        outputPath: dest,
      });
    } catch (e) {
      pushToast({
        kind: "error",
        title: "Erro ao baixar PDF",
        subtitle: extractErrorMessage(e),
      });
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
        extraActions={
          job && !lastSignedLocked && job.output_files?.[0] ? (
            <button
              type="button"
              onClick={handleContinueCoSign}
              className="btn-secondary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
              Adicionar outra assinatura neste PDF
            </button>
          ) : undefined
        }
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

          {/* Live Cryptographic Verification Banner when loaded PDF already carries visible or invisible signatures */}
          {activeFile && existingVerify && existingVerify.total_signatures > 0 && (
            <div
              className={`surface-card rounded-2xl px-4 py-3 border flex flex-wrap items-start justify-between gap-3 text-xs ${
                existingVerify.overall_status === "tampered"
                  ? "border-red-500/50 bg-red-500/8"
                  : existingVerify.overall_status === "valid"
                  ? "border-emerald-500/40 bg-emerald-500/5"
                  : "border-blue-500/35 bg-blue-500/5"
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {existingVerify.overall_status === "tampered" ? (
                  <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 font-semibold text-main">
                    <span>
                      {existingVerify.overall_status === "tampered"
                        ? "Alerta: assinatura digital comprometida ou documento adulterado"
                        : `${existingVerify.total_signatures} assinatura(s) digital(is) verificada(s) neste PDF`}
                    </span>
                    {existingVerify.invisible_count > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
                        <EyeOff className="w-2.5 h-2.5" />
                        {existingVerify.invisible_count} invisível(is)
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-sub leading-snug">
                    {existingVerify.overall_summary}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {existingVerify.signatures.map((s) => (
                      <span
                        key={`${s.index}_${s.field_name}`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full surface-subtle text-[10px] text-sub"
                      >
                        {s.crypto_valid && !s.modified_after_signing ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <ShieldAlert className="w-3 h-3 text-red-600 dark:text-red-400" />
                        )}
                        #{s.index} {s.signer_name}
                        {s.is_invisible ? " (invisível)" : s.page_number ? ` (pág. ${s.page_number})` : ""}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Security banner whenever an already-locked PDF (DocMDP P=1 / FieldMDP All) is loaded */}
          {activeFile && docLockInfo.locked && (
            <div className="surface-card rounded-2xl px-4 py-3.5 border border-amber-500/45 bg-amber-500/5 flex items-start gap-3">
              <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0 text-xs">
                <div className="font-semibold text-main">
                  Documento bloqueado por assinatura digital (Somente leitura)
                </div>
                <p className="text-[11px] text-sub leading-relaxed">
                  {docLockInfo.lockedBy ? (
                    <>
                      Bloqueado por <strong className="text-main">{docLockInfo.lockedBy}</strong>
                      {docLockInfo.signatureCount > 0
                        ? ` (${docLockInfo.signatureCount} assinatura(s) no documento). `
                        : ". "}
                    </>
                  ) : null}
                  {docLockInfo.lockPolicy || "ISO 32000-1 DocMDP P=1 / FieldMDP All"} — novas
                  assinaturas e alterações foram desativadas para preservar a validade criptográfica.
                </p>
              </div>
            </div>
          )}

          {/* Co-signing session indicator when chaining multiple signatures on the same PDF */}
          {activeFile && sessionSignatures.length > 0 && workingPdfPath && (
            <div className="surface-card rounded-2xl px-4 py-3 border border-blue-500/35 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-main">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent-icon)] shrink-0" />
                  Modo co-assinatura • {sessionSignatures.length}{" "}
                  {sessionSignatures.length === 1
                    ? "assinatura já aplicada"
                    : "assinaturas já aplicadas"}{" "}
                  neste PDF
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {sessionSignatures.map((s, idx) => (
                    <span
                      key={s.id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full surface-subtle text-[10px] text-sub"
                    >
                      <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      #{idx + 1} {s.signer} ({s.at})
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDownloadCurrentWorkingPdf}
                  className="btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar PDF atual
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWorkingPdfPath(null);
                    setSessionSignatures([]);
                    setLastSignedLocked(false);
                  }}
                  className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Recomeçar do original
                </button>
              </div>
            </div>
          )}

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
                {docLockInfo.locked
                  ? "Documento bloqueado por assinatura digital (somente leitura)"
                  : isCertSigningMode
                  ? certPositionMode === "invisible"
                    ? "Assinatura invisível ativa • Nenhuma marca visual será inserida na página"
                    : certPositionMode === "auto"
                    ? "Posição automática (canto inf. dir.) • Arraste a assinatura para ajustar"
                    : "Clique na página ou arraste a assinatura (tamanho padrão gov.br)"
                  : "Clique e arraste na página para demarcar a área da assinatura"}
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

            {/* Interactive PDF Page Canvas */}
            <div className="p-4 pb-8 bg-zinc-200/70 dark:bg-[#0b0b10] h-[78vh] min-h-[720px] max-h-[980px] overflow-auto flex items-start">
              {loadingPage && !pageImg ? (
                <div className="py-24 flex items-center gap-2 text-xs text-sub mx-auto">
                  <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-icon)]" />
                  Renderizando página do PDF...
                </div>
              ) : (
                pageImg && (
                  <div
                    ref={stageRef}
                    onPointerDown={(ev) => {
                      if (loupeEnabled) return;
                      handleStagePointerDown(ev);
                    }}
                    onPointerMove={handleStagePointerMove}
                    onPointerUp={handleStagePointerUp}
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
                    style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: `${Math.round(zoom * 780)}px` }}
                    className={`relative h-fit self-start mx-auto bg-white rounded-md shadow-lg border border-black/15 select-none touch-none shrink-0 ${
                      loupeEnabled
                        ? "cursor-zoom-in"
                        : docLockInfo.locked || (isCertSigningMode && certPositionMode === "invisible")
                        ? "cursor-default"
                        : "cursor-crosshair"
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

                    {/* Existing Demarcated Signature Areas on this page (draggable!) */}
                    {visibleOnPage.map(({ item, pages }) => {
                      const isSel = item.id === selectedPlacement?.id;
                      const isReplicated = item.originPage !== pageNum;
                      const isMovingThis = moveDrag?.id === item.id;
                      return (
                        <div
                          key={item.id}
                          onPointerDown={(ev) => {
                            if (ev.button !== 0) return;
                            ev.stopPropagation();
                            setSelectedId(item.id);
                            if (stageRef.current) {
                              stageRef.current.setPointerCapture(ev.pointerId);
                            }
                            const pt = getStageNorm(ev.clientX, ev.clientY);
                            setMoveDrag({
                              id: item.id,
                              offsetX: pt.x - item.xNorm,
                              offsetY: pt.y - item.yNorm,
                            });
                            if (item.isAutoCert) {
                              setCertPositionMode("custom");
                            }
                          }}
                          style={{
                            left: `${item.xNorm * 100}%`,
                            top: `${item.yNorm * 100}%`,
                            width: `${item.wNorm * 100}%`,
                            height: `${item.hNorm * 100}%`,
                          }}
                          title="Arraste para reposicionar a assinatura"
                          className={`absolute rounded flex items-center justify-center transition-colors group ${
                            isMovingThis ? "cursor-grabbing" : "cursor-grab"
                          } ${
                            isSel
                              ? "ring-1 ring-blue-500/90 border border-dashed border-blue-500/80 bg-transparent"
                              : "border border-dashed border-zinc-500/50 hover:border-blue-500/80 bg-transparent"
                          }`}
                        >
                          <img
                            src={item.previewImageUrl}
                            alt="Assinatura demarcada"
                            draggable={false}
                            className="w-full h-full object-contain pointer-events-none"
                          />
                          <span className="absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-zinc-900/85 text-white text-[9px] font-semibold whitespace-nowrap pointer-events-none inline-flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <Move className="w-2.5 h-2.5" />
                            {item.isAutoCert
                              ? "Padrão corporativo"
                              : isReplicated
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
                            className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow hover:bg-red-700 cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}

                    {/* Live Drag-to-Demarcate Marquee (drawn-only mode) */}
                    {dragBox && (
                      <div
                        style={{
                          left: `${Math.min(dragBox.startX, dragBox.curX) * 100}%`,
                          top: `${Math.min(dragBox.startY, dragBox.curY) * 100}%`,
                          width: `${Math.abs(dragBox.curX - dragBox.startX) * 100}%`,
                          height: `${Math.abs(dragBox.curY - dragBox.startY) * 100}%`,
                        }}
                        className="absolute border-2 border-dashed border-blue-500 bg-blue-600/15 rounded-md pointer-events-none flex items-center justify-center"
                      >
                        <span className="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-semibold">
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
                className="relative w-full h-28 rounded-xl border border-dashed border-[var(--border-strong)] bg-white dark:bg-zinc-950/90 flex items-center justify-center overflow-hidden cursor-pointer hover:border-blue-500 transition group"
              >
                {sigDataUrl && strokes.length === 0 ? (
                  <img
                    src={sigDataUrl}
                    alt="Assinatura salva"
                    className="w-full h-full object-contain p-2 pointer-events-none"
                  />
                ) : (
                  <canvas
                    ref={inlineCanvasRef}
                    width={320}
                    height={112}
                    className="w-full h-full object-contain pointer-events-none"
                  />
                )}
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
                onClick={() => handleImportSignatureImage(false)}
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
                      ? "pandora-gradient text-white font-semibold"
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
                      ? "pandora-gradient text-white font-semibold"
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
                        const hasSaved = savedProfileKeys.has(getCertProfileKey(mc));
                        return (
                          <button
                            key={mc.thumbprint || mc.serial_number}
                            type="button"
                            onClick={() => {
                              if (isSelected) {
                                setCertInfo(null);
                                setLoadedProfileForCert(false);
                                setSaveProfileOnSign(false);
                                setPlacements((prev) => prev.filter((p) => !p.isAutoCert));
                                if (placementKind !== "drawn") setPlacementKind("drawn");
                              } else {
                                applySelectedCertificate(
                                  mc,
                                  "Certificado da máquina selecionado"
                                );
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
                              <div className="flex items-center gap-1 shrink-0">
                                {hasSaved && (
                                  <span
                                    title="Configurações salvas para este certificado"
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-blue-600/15 text-blue-600 dark:text-sky-400 text-[9px] font-semibold"
                                  >
                                    <BookmarkCheck className="w-2.5 h-2.5" />
                                    Salvo
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${
                                    mc.is_valid_now
                                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                      : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                  }`}
                                >
                                  {mc.is_valid_now ? "Ativo" : "Expirado"}
                                </span>
                              </div>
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
                <div className="surface-subtle rounded-xl p-3 space-y-2.5 text-[11px]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-semibold text-main leading-tight break-words">
                      {certInfo.subject_cn}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCertInfo(null);
                        setLoadedProfileForCert(false);
                        setSaveProfileOnSign(false);
                        setPlacements((prev) => prev.filter((p) => !p.isAutoCert));
                        if (placementKind !== "drawn") setPlacementKind("drawn");
                      }}
                      title="Desmarcar certificado"
                      className="text-muted hover:text-red-600 cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {loadedProfileForCert && (
                    <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-blue-600/10 border border-blue-500/25 text-[10px]">
                      <span className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-sky-400">
                        <BookmarkCheck className="w-3 h-3 shrink-0" />
                        Configuração salva aplicada
                      </span>
                      <button
                        type="button"
                        onClick={handleResetSavedCertProfile}
                        className="text-sub hover:text-red-600 underline cursor-pointer shrink-0"
                      >
                        Restaurar padrão
                      </button>
                    </div>
                  )}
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

                  {/* Live Corporate Transparent Seal Preview + Customize Appearance Button (hidden in Invisible mode) */}
                  {certPositionMode !== "invisible" && liveCertSealUrl && (
                    <div className="space-y-1.5 pt-1 border-t border-subtle">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-medium text-muted">
                          Aparência da assinatura (fundo transparente)
                        </span>
                        <button
                          type="button"
                          onClick={openAppearanceModal}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-text)] hover:underline cursor-pointer"
                        >
                          <SlidersHorizontal className="w-3 h-3" />
                          Personalizar
                        </button>
                      </div>
                      <div
                        onClick={openAppearanceModal}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") openAppearanceModal();
                        }}
                        title="Clique para personalizar a aparência da assinatura"
                        style={{
                          backgroundImage:
                            "linear-gradient(45deg, #ececee 25%, transparent 25%), linear-gradient(-45deg, #ececee 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #ececee 75%), linear-gradient(-45deg, transparent 75%, #ececee 75%)",
                          backgroundSize: "12px 12px",
                          backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0px",
                        }}
                        className="w-full rounded-lg border border-subtle bg-white p-2 flex items-center justify-center cursor-pointer hover:border-blue-500 transition"
                      >
                        <img
                          src={liveCertSealUrl}
                          alt="Prévia da assinatura corporativa"
                          className="w-full max-h-20 object-contain pointer-events-none"
                        />
                      </div>
                    </div>
                  )}

                  {/* Position Mode: Automated Bottom-Right vs Custom Click/Drag vs Invisible (No visual mark!) */}
                  <div className="space-y-1.5 pt-1 border-t border-subtle">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-medium text-muted">
                        Modo de exibição da assinatura:
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1 text-[11px]">
                      <button
                        type="button"
                        onClick={applyAutoBottomRight}
                        className={`inline-flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg cursor-pointer transition ${
                          certPositionMode === "auto" ? "tab-btn-active" : "tab-btn"
                        }`}
                      >
                        <Sparkles className="w-3 h-3 shrink-0" />
                        Auto
                      </button>
                      <button
                        type="button"
                        onClick={() => setCertPositionMode("custom")}
                        className={`inline-flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg cursor-pointer transition ${
                          certPositionMode === "custom" ? "tab-btn-active" : "tab-btn"
                        }`}
                      >
                        <Crosshair className="w-3 h-3 shrink-0" />
                        Livre
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCertPositionMode("invisible");
                          setPlacements((prev) =>
                            prev.filter(
                              (p) => p.kind !== "cert_seal" && p.kind !== "drawn_and_cert"
                            )
                          );
                        }}
                        title="Assina criptograficamente o PDF sem inserir nenhuma marca visual na página"
                        className={`inline-flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg cursor-pointer transition ${
                          certPositionMode === "invisible" ? "tab-btn-active" : "tab-btn"
                        }`}
                      >
                        <EyeOff className="w-3 h-3 shrink-0" />
                        Invisível
                      </button>
                    </div>

                    {certPositionMode === "invisible" && (
                      <div className="rounded-xl bg-indigo-500/8 border border-indigo-500/25 p-2.5 space-y-2 text-[10px] text-sub">
                        <div className="flex items-start gap-1.5 text-indigo-700 dark:text-indigo-300 font-medium leading-snug">
                          <EyeOff className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            Nenhuma marca visual será inserida na página. A assinatura PAdES/PKCS#7
                            ficará gravada apenas nos metadados criptográficos do PDF.
                          </span>
                        </div>
                        <div className="space-y-1.5 pt-1">
                          <input
                            type="text"
                            value={certReason}
                            onChange={(e) => setCertReason(e.target.value)}
                            placeholder="Motivo (nos metadados da assinatura)"
                            className="field-input w-full px-2.5 py-1.5 text-[11px]"
                          />
                          <input
                            type="text"
                            value={certLocation}
                            onChange={(e) => setCertLocation(e.target.value)}
                            placeholder="Localização (nos metadados da assinatura)"
                            className="field-input w-full px-2.5 py-1.5 text-[11px]"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Mode Switcher: Corporate Certificate vs Freehand Drawn Signature */}
              <div className="space-y-1.5 pt-1 border-t border-subtle">
                <div className="text-[11px] font-medium text-muted">
                  Modo de assinatura:
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px]">
                  <button
                    type="button"
                    disabled={!certInfo}
                    onClick={() => setPlacementKind("cert_seal")}
                    className={`py-1.5 px-2 rounded-lg text-center cursor-pointer disabled:opacity-35 ${
                      placementKind !== "drawn" && certInfo ? "tab-btn-active" : "tab-btn"
                    }`}
                  >
                    Certificado digital
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlacementKind("drawn")}
                    className={`py-1.5 px-2 rounded-lg text-center cursor-pointer ${
                      placementKind === "drawn" ? "tab-btn-active" : "tab-btn"
                    }`}
                  >
                    Desenho livre
                  </button>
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

              {/* Final Action Button + Optional ISO 32000-1 Document Lock */}
              <div className="pt-2 border-t border-subtle flex flex-col gap-2.5">
                {certInfo && !docLockInfo.locked && (
                  <label
                    className="flex items-start gap-2.5 text-[11px] text-sub cursor-pointer select-none"
                    title="Certifica e grava bloqueio ISO 32000-1 (DocMDP P=1 / FieldMDP All / SigFieldLock) impedindo novas edições, preenchimentos ou assinaturas"
                  >
                    <input
                      type="checkbox"
                      checked={lockDocument}
                      onChange={(e) => setLockDocument(e.target.checked)}
                      className="mt-0.5 shrink-0 accent-blue-600"
                    />
                    <span className="leading-snug">
                      <strong className="text-main font-medium block">
                        Bloquear o documento após assinar
                      </strong>
                      <span className="text-[10px] text-muted">
                        Certifica e trava alterações, campos e novas assinaturas (ISO 32000-1 • use no último signatário)
                      </span>
                    </span>
                  </label>
                )}

                <button
                  type="button"
                  disabled={busy || docLockInfo.locked || (placements.length === 0 && !certInfo)}
                  onClick={handleSignAndSave}
                  className="btn-primary w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  {busy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : docLockInfo.locked ? (
                    <Lock className="w-4 h-4" />
                  ) : certInfo ? (
                    <Award className="w-4 h-4" />
                  ) : (
                    <PenTool className="w-4 h-4" />
                  )}
                  {docLockInfo.locked
                    ? "Documento bloqueado (somente leitura)"
                    : certInfo && isCertSigningMode && certPositionMode === "invisible"
                    ? "Assinar invisivelmente com certificado"
                    : certInfo
                    ? "Assinar com certificado"
                    : "Assinar PDF"}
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
                          ? "border-blue-500 scale-110 ring-2 ring-blue-500/30"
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

      {/* ==================== ADOBE-STYLE CUSTOMIZE SIGNATURE APPEARANCE MODAL ==================== */}
      {appearanceModalOpen && certInfo && (
        <div
          onClick={() => setAppearanceModalOpen(false)}
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-elevated w-full max-w-2xl rounded-2xl shadow-2xl border border-[var(--border-strong)] overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 py-3.5 border-b border-subtle flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[var(--accent-icon)]" />
                <h2 className="text-sm font-bold text-main">
                  Personalizar a aparência da assinatura
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAppearanceModalOpen(false)}
                className="p-1.5 rounded-lg text-muted hover:text-main cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Top 4 Graphic Tabs: Texto | Desenhar | Imagem | Nenhum (identical to Adobe Acrobat!) */}
              <div className="flex items-center justify-center gap-2">
                {(
                  [
                    ["text", "Texto", Type],
                    ["draw", "Desenhar", PenTool],
                    ["image", "Imagem", ImageIcon],
                    ["none", "Nenhum", Ban],
                  ] as const
                ).map(([id, label, Icon]) => {
                  const active = appearanceDraft.graphicMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() =>
                        setAppearanceDraft((prev) => ({ ...prev, graphicMode: id }))
                      }
                      className={`flex flex-col items-center gap-1 px-4 py-2 rounded-xl text-xs transition cursor-pointer border ${
                        active
                          ? "option-card-active text-[var(--accent-text)] font-semibold"
                          : "surface-subtle border-transparent text-sub hover:text-main"
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Live High-DPI Transparent Preview Stage */}
              <div className="space-y-1.5">
                <div
                  style={{
                    backgroundImage:
                      "linear-gradient(45deg, #ececee 25%, transparent 25%), linear-gradient(-45deg, #ececee 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #ececee 75%), linear-gradient(-45deg, transparent 75%, #ececee 75%)",
                    backgroundSize: "16px 16px",
                    backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
                  }}
                  className="w-full h-44 rounded-xl border border-[var(--border-strong)] bg-white flex items-center justify-center p-4 overflow-hidden"
                >
                  {appearanceDraftPreviewUrl ? (
                    <img
                      src={appearanceDraftPreviewUrl}
                      alt="Prévia da assinatura corporativa"
                      className="max-w-full max-h-full object-contain"
                    />
                  ) : (
                    <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-icon)]" />
                  )}
                </div>

                {/* Contextual Quick Actions for Draw / Image */}
                <div className="flex items-center justify-end text-xs min-h-[20px]">
                  <div className="flex items-center gap-3">
                    {appearanceDraft.graphicMode === "draw" && (
                      <>
                        <button
                          type="button"
                          onClick={() => setSigModalOpen(true)}
                          className="text-[var(--accent-text)] font-semibold hover:underline cursor-pointer"
                        >
                          {sigDataUrl ? "Redesenhar" : "Desenhar assinatura"}
                        </button>
                        {sigDataUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              setStrokes([]);
                              setSigDataUrl(null);
                            }}
                            className="text-muted hover:text-red-600 cursor-pointer"
                          >
                            Limpar
                          </button>
                        )}
                      </>
                    )}
                    {appearanceDraft.graphicMode === "image" && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleImportSignatureImage(true)}
                          className="text-[var(--accent-text)] font-semibold hover:underline cursor-pointer"
                        >
                          Procurar
                        </button>
                        {(importedImgDataUrl || sigDataUrl) && (
                          <button
                            type="button"
                            onClick={() => setImportedImgDataUrl(null)}
                            className="text-muted hover:text-red-600 cursor-pointer"
                          >
                            Limpar
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Lower Controls Grid: Incluir texto (left) + Direção do texto & Metadados (right) */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 pt-2 border-t border-subtle text-xs">
                <div className="sm:col-span-7 space-y-2.5">
                  <div className="font-semibold text-main">Incluir texto</div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sub">
                    {(
                      [
                        ["showName", "Nome"],
                        ["showDistinguishedName", "Nome distinto"],
                        ["showDate", "Data"],
                        ["showLogo", "Logotipo"],
                        ["showLocation", "Localização"],
                        ["showLabels", "Etiquetas"],
                        ["showReason", "Motivo"],
                      ] as const
                    ).map(([key, label]) => (
                      <label
                        key={key}
                        className="inline-flex items-center gap-2 cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={appearanceDraft[key]}
                          onChange={(e) =>
                            setAppearanceDraft((prev) => ({
                              ...prev,
                              [key]: e.target.checked,
                            }))
                          }
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>

                  {/* Custom Background Logo Image & Live Opacity Controls */}
                  {appearanceDraft.showLogo && (
                    <div className="surface-subtle rounded-xl p-3 space-y-2.5 border border-subtle mt-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-main text-[11px]">
                          Logotipo de fundo
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleImportLogoImage}
                            className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
                          >
                            <ImagePlus className="w-3 h-3 text-[var(--accent-icon)]" />
                            {appearanceDraft.logoImageDataUrl
                              ? "Trocar imagem"
                              : "Importar imagem"}
                          </button>
                          {appearanceDraft.logoImageDataUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setAppearanceDraft((prev) => ({
                                  ...prev,
                                  logoImageDataUrl: null,
                                }))
                              }
                              title="Remover imagem personalizada e voltar ao selo padrão"
                              className="p-1 rounded-lg text-muted hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {appearanceDraft.logoImageDataUrl && (
                        <div className="flex items-center gap-2.5">
                          <img
                            src={appearanceDraft.logoImageDataUrl}
                            alt="Miniatura do logotipo"
                            className="w-10 h-10 rounded-lg object-contain bg-white border border-subtle p-1 shrink-0"
                          />
                          <span className="text-[10px] text-sub leading-snug">
                            Imagem personalizada aplicada ao fundo da assinatura (proporção preservada).
                          </span>
                        </div>
                      )}

                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted">Opacidade do logotipo</span>
                          <span className="font-semibold text-main tabular-nums">
                            {Math.round((appearanceDraft.logoOpacity ?? 0.18) * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min="0.05"
                          max="1"
                          step="0.01"
                          value={appearanceDraft.logoOpacity ?? 0.18}
                          onChange={(e) =>
                            setAppearanceDraft((prev) => ({
                              ...prev,
                              logoOpacity: parseFloat(e.target.value),
                            }))
                          }
                          className="w-full accent-blue-600"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="sm:col-span-5 space-y-3">
                  <div className="space-y-1.5">
                    <div className="font-semibold text-main">Direção do texto</div>
                    <div className="inline-flex items-center rounded-xl surface-subtle p-1 gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setAppearanceDraft((prev) => ({ ...prev, textAlign: "auto" }))
                        }
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] cursor-pointer transition ${
                          appearanceDraft.textAlign === "auto"
                            ? "pandora-gradient text-white font-semibold"
                            : "text-sub hover:text-main"
                        }`}
                      >
                        Automático
                      </button>
                      <button
                        type="button"
                        title="Alinhar à esquerda"
                        onClick={() =>
                          setAppearanceDraft((prev) => ({ ...prev, textAlign: "left" }))
                        }
                        className={`p-1.5 rounded-lg cursor-pointer transition ${
                          appearanceDraft.textAlign === "left"
                            ? "pandora-gradient text-white"
                            : "text-sub hover:text-main"
                        }`}
                      >
                        <AlignLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Alinhar à direita"
                        onClick={() =>
                          setAppearanceDraft((prev) => ({ ...prev, textAlign: "right" }))
                        }
                        className={`p-1.5 rounded-lg cursor-pointer transition ${
                          appearanceDraft.textAlign === "right"
                            ? "pandora-gradient text-white"
                            : "text-sub hover:text-main"
                        }`}
                      >
                        <AlignRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="font-semibold text-main">Dados do certificado</div>
                    <input
                      type="text"
                      value={certReason}
                      onChange={(e) => setCertReason(e.target.value)}
                      placeholder="Motivo (ex.: Aprovação / Despacho)"
                      className="field-input w-full px-2.5 py-1.5 text-[11px]"
                    />
                    <input
                      type="text"
                      value={certLocation}
                      onChange={(e) => setCertLocation(e.target.value)}
                      placeholder="Localização (ex.: São Paulo, Brasil)"
                      className="field-input w-full px-2.5 py-1.5 text-[11px]"
                    />
                  </div>
                </div>
              </div>

              {/* Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-subtle">
                {certInfo ? (
                  <label className="inline-flex items-center gap-2 text-[11px] text-sub cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={saveProfileOnSign}
                      onChange={(e) => setSaveProfileOnSign(e.target.checked)}
                      className="accent-blue-600"
                    />
                    <span>Salvar como padrão para este certificado</span>
                  </label>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAppearanceModalOpen(false)}
                    className="btn-secondary px-4 py-2 rounded-xl text-xs cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={saveAppearanceModal}
                    className="btn-primary inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    Salvar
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
