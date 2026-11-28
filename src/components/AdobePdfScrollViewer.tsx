import React, { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Lock,
  Scissors,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api, extractErrorMessage } from "@/services/tauriApi";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface AdobePdfScrollViewerProps {
  pdfPath: string;
  title?: string;
  badge?: string;
  /** Optional 1-based page numbers after which a visual split cut marker is displayed */
  cutAfterPages?: Set<number>;
  maxHeightClass?: string;
  onLoadedMeta?: (numPages: number) => void;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

interface LazyPdfPageProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  containerEl: HTMLDivElement | null;
  onVisible: (pageNumber: number) => void;
  registerRef: (pageNumber: number, el: HTMLDivElement | null) => void;
}

const LazyPdfPage: React.FC<LazyPdfPageProps> = ({
  pdfDoc,
  pageNumber,
  scale,
  containerEl,
  onVisible,
  registerRef,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shouldRender, setShouldRender] = useState(pageNumber <= 3);
  const [renderedKey, setRenderedKey] = useState("");
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 595, h: 842 });

  useEffect(() => {
    registerRef(pageNumber, hostRef.current);
    return () => registerRef(pageNumber, null);
  }, [pageNumber, registerRef]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !containerEl) return;

    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setShouldRender(true);
            if (entry.intersectionRatio >= 0.35) {
              onVisible(pageNumber);
            }
          }
        }
      },
      {
        root: containerEl,
        rootMargin: "360px 0px",
        threshold: [0.01, 0.35, 0.6],
      }
    );

    obs.observe(el);
    return () => obs.disconnect();
  }, [containerEl, pageNumber, onVisible]);

  useEffect(() => {
    if (!shouldRender) return;
    let cancelled = false;
    const renderKey = `${pageNumber}_${scale.toFixed(2)}`;
    if (renderedKey === renderKey) return;

    async function draw() {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const vp = page.getViewport({ scale });
        setDims({ w: Math.round(vp.width), h: Math.round(vp.height) });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({
          canvasContext: ctx,
          viewport: vp,
          annotationMode: pdfjsLib.AnnotationMode.ENABLE,
        }).promise;
        if (!cancelled) setRenderedKey(renderKey);
      } catch {
        // Ignore cancelled/disposed render
      }
    }
    draw();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, scale, shouldRender, renderedKey]);

  return (
    <div
      ref={hostRef}
      className="flex flex-col items-center gap-1.5 scroll-mt-3"
    >
      <div
        className="relative bg-white rounded-md shadow-md border border-black/10 overflow-hidden flex items-center justify-center"
        style={{
          width: `${Math.min(dims.w, 860)}px`,
          maxWidth: "100%",
          minHeight: renderedKey ? undefined : "340px",
        }}
      >
        <canvas ref={canvasRef} className="w-full h-auto block" />
        {!renderedKey && (
          <div className="absolute inset-0 flex items-center justify-center bg-zinc-100/90 text-zinc-500 text-xs gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
            Página {pageNumber}
          </div>
        )}
      </div>
      <span className="text-[11px] font-medium text-muted tabular-nums">
        Página {pageNumber}
      </span>
    </div>
  );
};

/**
 * Adobe Acrobat-style scrollable PDF viewer with lazy IntersectionObserver page rendering,
 * live editable page number input, prev/next arrows, zoom controls, and optional split cut lines.
 */
export const AdobePdfScrollViewer: React.FC<AdobePdfScrollViewerProps> = ({
  pdfPath,
  title,
  badge,
  cutAfterPages,
  maxHeightClass = "h-[78vh] min-h-[720px] max-h-[960px]",
  onLoadedMeta,
}) => {
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [activePassword, setActivePassword] = useState<string | undefined>(undefined);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1.0);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const programmaticScrollRef = useRef(false);

  const registerRef = React.useCallback((p: number, el: HTMLDivElement | null) => {
    if (el) pageRefs.current.set(p, el);
    else pageRefs.current.delete(p);
  }, []);

  const handleVisible = React.useCallback((p: number) => {
    if (programmaticScrollRef.current) return;
    setCurrentPage(p);
    setPageInput(String(p));
  }, []);

  useEffect(() => {
    setActivePassword(undefined);
    setPasswordInput("");
    setNeedsPassword(false);
  }, [pdfPath]);

  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    async function load() {
      if (!pdfPath) {
        setPdfDoc(null);
        setNumPages(0);
        return;
      }
      setLoading(true);
      setError(null);
      setNeedsPassword(false);
      setCurrentPage(1);
      setPageInput("1");
      try {
        const b64 = await api.readFileBase64(pdfPath);
        if (cancelled) return;
        const bytes = base64ToUint8Array(b64);
        const doc = await pdfjsLib.getDocument({
          data: bytes,
          password: activePassword,
        }).promise;
        if (cancelled) {
          doc.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        onLoadedMeta?.(doc.numPages);
      } catch (e: unknown) {
        if (!cancelled) {
          const errObj = e as { name?: string; message?: string };
          const msg = extractErrorMessage(e);
          if (
            errObj?.name === "PasswordException" ||
            msg.toLowerCase().includes("password")
          ) {
            setNeedsPassword(true);
            setPdfDoc(null);
            setNumPages(0);
            if (activePassword !== undefined) {
              setError("Senha incorreta. Tente novamente.");
            }
          } else {
            setError(msg);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
      loadedDoc?.destroy();
    };
  }, [pdfPath, activePassword, onLoadedMeta]);

  const jumpToPage = (targetRaw: number) => {
    if (numPages <= 0) return;
    const target = Math.max(1, Math.min(numPages, Math.round(targetRaw)));
    const distance = Math.abs(target - currentPage);
    setCurrentPage(target);
    setPageInput(String(target));
    const el = pageRefs.current.get(target);
    if (el) {
      programmaticScrollRef.current = true;
      el.scrollIntoView({ behavior: distance > 6 ? "auto" : "smooth", block: "start" });
      window.setTimeout(() => {
        programmaticScrollRef.current = false;
      }, distance > 6 ? 250 : 480);
    }
  };

  const handlePageInputCommit = () => {
    const parsed = parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      jumpToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  };

  return (
    <div className="surface-card rounded-2xl overflow-hidden flex flex-col">
      {/* Adobe-Style Top Viewer Toolbar */}
      <div className="px-4 py-2.5 border-b border-subtle surface-subtle flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {title && (
            <span className="text-xs font-semibold text-main truncate max-w-[260px]" title={title}>
              {title}
            </span>
          )}
          {badge && (
            <span className="pill-accent px-2 py-0.5 rounded-md text-[10px] font-semibold shrink-0">
              {badge}
            </span>
          )}
        </div>

        {/* Editable Pagination Controls (Adobe style) */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={currentPage <= 1 || numPages === 0}
            onClick={() => jumpToPage(currentPage - 1)}
            title="Página anterior"
            className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handlePageInputCommit();
            }}
            className="inline-flex items-center gap-1.5 text-xs text-sub"
          >
            <span>Página</span>
            <input
              type="text"
              inputMode="numeric"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ""))}
              onBlur={handlePageInputCommit}
              aria-label="Ir para página"
              className="field-input w-12 px-2 py-1 text-center text-xs font-semibold tabular-nums"
            />
            <span className="tabular-nums text-muted">de {numPages || "—"}</span>
          </form>

          <button
            type="button"
            disabled={currentPage >= numPages || numPages === 0}
            onClick={() => jumpToPage(currentPage + 1)}
            title="Próxima página"
            className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1 text-xs">
          <button
            type="button"
            disabled={zoom <= 0.6}
            onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.15).toFixed(2)))}
            title="Diminuir zoom"
            className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-11 text-center text-[11px] font-medium text-sub tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            disabled={zoom >= 1.75}
            onClick={() => setZoom((z) => Math.min(1.75, +(z + 0.15).toFixed(2)))}
            title="Aumentar zoom"
            className="btn-secondary p-1.5 rounded-lg disabled:opacity-35 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Document Viewport */}
      <div
        ref={scrollContainerRef}
        className={`${maxHeightClass} overflow-y-auto px-5 py-6 bg-zinc-200/65 dark:bg-[#0b0b10] space-y-5`}
      >
        {loading && (
          <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-xs text-sub">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-icon)]" />
            <span>Carregando visualização do PDF...</span>
          </div>
        )}

        {needsPassword && !loading && (
          <div className="py-16 flex flex-col items-center justify-center gap-3">
            <div className="surface-card rounded-2xl p-6 max-w-sm w-full space-y-3 text-center shadow-lg">
              <div className="w-10 h-10 rounded-xl pill-accent mx-auto flex items-center justify-center">
                <Lock className="w-5 h-5" />
              </div>
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-main">PDF protegido por senha</div>
                <p className="text-[11px] text-sub">
                  Digite a senha para desbloquear a pré-visualização deste documento.
                </p>
              </div>
              {error && <div className="text-[11px] text-red-600 font-medium">{error}</div>}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (passwordInput) setActivePassword(passwordInput);
                }}
                className="flex gap-2"
              >
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Digite a senha..."
                  className="field-input flex-1 px-3 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  className="btn-primary px-3.5 py-1.5 rounded-lg text-xs cursor-pointer"
                >
                  Abrir
                </button>
              </form>
            </div>
          </div>
        )}

        {error && !needsPassword && (
          <div className="banner-danger rounded-xl p-4 text-xs">
            Não foi possível pré-visualizar o PDF: {error}
          </div>
        )}

        {!loading && !error && !needsPassword && pdfDoc && (
          <>
            {Array.from({ length: numPages }, (_, idx) => idx + 1).map((pnum) => (
              <React.Fragment key={pnum}>
                <LazyPdfPage
                  pdfDoc={pdfDoc}
                  pageNumber={pnum}
                  scale={0.9 * zoom}
                  containerEl={scrollContainerRef.current}
                  onVisible={handleVisible}
                  registerRef={registerRef}
                />
                {cutAfterPages?.has(pnum) && pnum < numPages && (
                  <div className="flex items-center gap-3 py-1 select-none">
                    <div className="flex-1 border-t-2 border-dashed border-orange-500/70" />
                    <span className="pill-accent px-2.5 py-0.5 rounded-full text-[10px] font-semibold inline-flex items-center gap-1">
                      <Scissors className="w-3 h-3" />
                      Corte aqui (após pág. {pnum})
                    </span>
                    <div className="flex-1 border-t-2 border-dashed border-orange-500/70" />
                  </div>
                )}
              </React.Fragment>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
