import React, { useEffect, useRef } from "react";
import { Search, ZoomIn, ZoomOut } from "lucide-react";

export const PDF_MIN_ZOOM = 0.75;
export const PDF_MAX_ZOOM = 2.5;
export const PDF_ZOOM_STEP = 0.25;
export const LOUPE_DIAMETER = 188;
export const LOUPE_MAGNIFICATION = 2.4;

export interface ImageLoupePoint {
  x: number;
  y: number;
  cx: number;
  cy: number;
  baseW: number;
  baseH: number;
}

interface PdfZoomLoupeControlsProps {
  zoom: number;
  onChangeZoom: (nextZoom: number) => void;
  loupeEnabled: boolean;
  onToggleLoupe: () => void;
  minZoom?: number;
  maxZoom?: number;
  step?: number;
}

/**
 * Unified Pandora Horizon toolbar cluster:
 * - Icon-only magnifying glass toggle button (no text label)
 * - Zoom out / clickable 100% reset / Zoom in up to 250%
 */
export const PdfZoomLoupeControls: React.FC<PdfZoomLoupeControlsProps> = ({
  zoom,
  onChangeZoom,
  loupeEnabled,
  onToggleLoupe,
  minZoom = PDF_MIN_ZOOM,
  maxZoom = PDF_MAX_ZOOM,
  step = PDF_ZOOM_STEP,
}) => {
  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={onToggleLoupe}
        title={
          loupeEnabled
            ? "Desativar lupa (2,4×)"
            : "Ativar lupa de ampliação (2,4×)"
        }
        aria-label={loupeEnabled ? "Desativar lupa" : "Ativar lupa"}
        aria-pressed={loupeEnabled}
        className={`p-1.5 rounded-lg cursor-pointer transition inline-flex items-center justify-center ${
          loupeEnabled ? "tab-btn-active" : "btn-secondary"
        }`}
      >
        <Search className="w-3.5 h-3.5" />
      </button>

      <div className="inline-flex items-center gap-0.5 surface-card border border-subtle rounded-lg p-0.5">
        <button
          type="button"
          disabled={zoom <= minZoom}
          onClick={() =>
            onChangeZoom(Math.max(minZoom, +(zoom - step).toFixed(2)))
          }
          title="Diminuir zoom"
          aria-label="Diminuir zoom"
          className="p-1 rounded-md text-sub hover:text-main hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onChangeZoom(1.0)}
          title="Redefinir zoom para 100%"
          className="px-1.5 py-0.5 rounded-md text-[11px] font-semibold text-main tabular-nums hover:bg-[var(--bg-hover)] cursor-pointer min-w-[44px] text-center"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          disabled={zoom >= maxZoom}
          onClick={() =>
            onChangeZoom(Math.min(maxZoom, +(zoom + step).toFixed(2)))
          }
          title="Aumentar zoom (até 250%)"
          aria-label="Aumentar zoom"
          className="p-1 rounded-md text-sub hover:text-main hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

interface PdfImageLoupeLensProps {
  src: string;
  point: ImageLoupePoint | null;
  rotationDeg?: number;
  magnification?: number;
  size?: number;
}

/**
 * Circular high-DPI magnifying glass lens for `<img>`-backed PDF pages.
 * Mathematically exact at any rotation angle (`0°`, `90°`, `180°`, `270°`).
 */
export const PdfImageLoupeLens: React.FC<PdfImageLoupeLensProps> = ({
  src,
  point,
  rotationDeg = 0,
  magnification = LOUPE_MAGNIFICATION,
  size = LOUPE_DIAMETER,
}) => {
  if (!point || !src) return null;
  const half = size / 2;
  return (
    <div
      style={{
        width: `${size}px`,
        height: `${size}px`,
        left: `${point.x - half}px`,
        top: `${point.y - half}px`,
      }}
      className="absolute z-40 rounded-full overflow-hidden pointer-events-none bg-white border-[2.5px] border-blue-500 ring-2 ring-white/85 dark:ring-slate-900/90 shadow-[0_14px_34px_rgba(11,19,43,0.32)]"
    >
      <div
        style={{
          position: "absolute",
          left: `${half - (point.x - point.cx) * magnification}px`,
          top: `${half - (point.y - point.cy) * magnification}px`,
          width: `${point.baseW * magnification}px`,
          height: `${point.baseH * magnification}px`,
          transform: `translate(-50%, -50%) rotate(${rotationDeg}deg)`,
        }}
      >
        <img
          src={src}
          alt=""
          draggable={false}
          className="w-full h-full max-w-none block select-none"
        />
      </div>
      <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full border border-blue-500/80 bg-blue-500/15" />
    </div>
  );
};

interface PdfCanvasLoupeLensProps {
  sourceCanvas: HTMLCanvasElement | null;
  x: number;
  y: number;
  displayW: number;
  displayH: number;
  magnification?: number;
  size?: number;
}

/**
 * 60 FPS zero-allocation circular magnifying glass lens for `<canvas>`-backed pages
 * inside AdobePdfScrollViewer (works effortlessly even on 100-page PDFs).
 */
export const PdfCanvasLoupeLens: React.FC<PdfCanvasLoupeLensProps> = ({
  sourceCanvas,
  x,
  y,
  displayW,
  displayH,
  magnification = LOUPE_MAGNIFICATION,
  size = LOUPE_DIAMETER,
}) => {
  const lensRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const lens = lensRef.current;
    if (!lens || !sourceCanvas || displayW <= 0 || displayH <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pxSize = Math.round(size * dpr);
    if (lens.width !== pxSize || lens.height !== pxSize) {
      lens.width = pxSize;
      lens.height = pxSize;
    }
    const ctx = lens.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pxSize, pxSize);

    const scaleX = sourceCanvas.width / displayW;
    const scaleY = sourceCanvas.height / displayH;
    const srcW = (size / magnification) * scaleX;
    const srcH = (size / magnification) * scaleY;
    const srcX = x * scaleX - srcW / 2;
    const srcY = y * scaleY - srcH / 2;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(sourceCanvas, srcX, srcY, srcW, srcH, 0, 0, pxSize, pxSize);
  }, [sourceCanvas, x, y, displayW, displayH, magnification, size]);

  const half = size / 2;
  return (
    <div
      style={{
        width: `${size}px`,
        height: `${size}px`,
        left: `${x - half}px`,
        top: `${y - half}px`,
      }}
      className="absolute z-40 rounded-full overflow-hidden pointer-events-none bg-white border-[2.5px] border-blue-500 ring-2 ring-white/85 dark:ring-slate-900/90 shadow-[0_14px_34px_rgba(11,19,43,0.32)]"
    >
      <canvas ref={lensRef} className="w-full h-full block" />
      <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full border border-blue-500/80 bg-blue-500/15" />
    </div>
  );
};
