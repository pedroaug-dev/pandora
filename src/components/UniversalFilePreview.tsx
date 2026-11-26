import React, { useEffect, useMemo, useState } from "react";
import {
  Archive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Music,
  Presentation,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { ArchiveInspectResult, MediaInspectResult } from "@/types/pandora";
import { api, extractErrorMessage, formatBytes } from "@/services/tauriApi";
import { AdobePdfScrollViewer } from "@/components/AdobePdfScrollViewer";
import { base64ToUint8Array } from "@/utils/pdfPageScope";

interface UniversalFilePreviewProps {
  filePath: string;
  fileName?: string;
  sizeBytes?: number;
  badge?: string;
  compactHeightClass?: string;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "svg", "avif"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "avi", "m4v"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac"]);
const HTML_EXTS = new Set(["html", "htm"]);
const CSV_EXTS = new Set(["csv", "tsv"]);
const TEXT_EXTS = new Set(["txt", "md", "json", "yaml", "yml", "xml", "log", "ini", "toml"]);
const ARCHIVE_EXTS = new Set(["zip", "7z", "tar", "gz", "tgz"]);
const OFFICE_EXTS = new Set(["docx", "pptx", "xlsx", "doc", "ppt", "xls"]);

function getExt(pathOrName: string): string {
  const base = pathOrName.split(/[\\/]/).pop() ?? pathOrName;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function getMimeForExt(ext: string): string {
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "ico":
      return "image/x-icon";
    case "svg":
      return "image/svg+xml";
    case "avif":
      return "image/avif";
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "mov":
      return "video/quicktime";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "ogg":
      return "audio/ogg";
    case "m4a":
      return "audio/mp4";
    case "flac":
      return "audio/flac";
    case "aac":
      return "audio/aac";
    default:
      return "application/octet-stream";
  }
}

function parseCsvSample(raw: string, ext: string): string[][] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0)
    .slice(0, 60);
  if (lines.length === 0) return [];
  const delim =
    ext === "tsv"
      ? "\t"
      : (lines[0].split(";").length > lines[0].split(",").length ? ";" : ",");
  return lines.map((line) => line.split(delim).map((cell) => cell.replace(/^"|"$/g, "").trim()));
}

/**
 * 100% Offline Universal File Previewer used across all Pandora tools:
 * - PDFs: Adobe-style continuous scroll viewer with editable pagination & zoom
 * - Images: Crisp zoomable preview with dimensions & transparency grid
 * - Video / Audio: Native offline player (Blob URL) + ffprobe technical metadata
 * - HTML / CSV / Markdown / JSON / YAML / XML / TXT: Live rendered/formatted preview
 * - ZIP / 7Z / TAR.GZ: Interactive file-contents table via archiveInspect
 * - DOCX / PPTX / XLSX: OpenXML structure summary (slide/sheet count & info)
 * - Full-screen Expand modal (blurred backdrop) for comfortable inspection before download
 */
export const UniversalFilePreview: React.FC<UniversalFilePreviewProps> = ({
  filePath,
  fileName,
  sizeBytes,
  badge,
  compactHeightClass = "h-[78vh] min-h-[720px] max-h-[960px]",
}) => {
  const displayName = fileName || filePath.split(/[\\/]/).pop() || filePath;
  const ext = useMemo(() => getExt(displayName || filePath), [displayName, filePath]);

  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Loaded previews by type
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgDims, setImgDims] = useState<{ w: number; h: number } | null>(null);
  const [imgZoom, setImgZoom] = useState(1.0);
  const [mediaBlobUrl, setMediaBlobUrl] = useState<string | null>(null);
  const [mediaInfo, setMediaInfo] = useState<MediaInspectResult | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [archiveInfo, setArchiveInfo] = useState<ArchiveInspectResult | null>(null);
  const [officePreviewPdf, setOfficePreviewPdf] = useState<string | null>(null);
  const [officeSummary, setOfficeSummary] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let createdBlobUrl: string | null = null;

    setError(null);
    setImgUrl(null);
    setImgDims(null);
    setImgZoom(1.0);
    setMediaBlobUrl(null);
    setMediaInfo(null);
    setTextContent(null);
    setArchiveInfo(null);
    setOfficePreviewPdf(null);
    setOfficeSummary(null);

    if (!filePath || ext === "pdf") {
      setLoading(false);
      return;
    }

    async function loadPreview() {
      setLoading(true);
      try {
        // Resolve exact size when not passed by caller
        let actualSize = sizeBytes ?? 0;
        if (!actualSize) {
          try {
            const inspected = await api.inspectFiles([filePath]);
            if (inspected[0]) actualSize = inspected[0].size_bytes;
          } catch {
            // ignore
          }
        }
        if (cancelled) return;

        if (IMAGE_EXTS.has(ext)) {
          const b64 = await api.readFileBase64(filePath);
          if (cancelled) return;
          setImgUrl(`data:${getMimeForExt(ext)};base64,${b64}`);
        } else if (VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
          api
            .mediaProbe(filePath)
            .then((info) => {
              if (!cancelled) setMediaInfo(info);
            })
            .catch(() => {});

          const canBrowserPlay =
            ext === "mp4" ||
            ext === "webm" ||
            ext === "mov" ||
            ext === "m4v" ||
            AUDIO_EXTS.has(ext);
          if (canBrowserPlay && (actualSize === 0 || actualSize <= 35 * 1024 * 1024)) {
            const b64 = await api.readFileBase64(filePath);
            if (cancelled) return;
            const bytes = base64ToUint8Array(b64);
            const blob = new Blob([bytes.buffer as ArrayBuffer], { type: getMimeForExt(ext) });
            createdBlobUrl = URL.createObjectURL(blob);
            setMediaBlobUrl(createdBlobUrl);
          }
        } else if (HTML_EXTS.has(ext) || CSV_EXTS.has(ext) || TEXT_EXTS.has(ext)) {
          if (actualSize > 6 * 1024 * 1024) {
            setTextContent(
              `Arquivo de texto grande (${formatBytes(actualSize)}). Use "Baixar" ou "Abrir pasta" para inspecionar completamente.`
            );
          } else {
            const b64 = await api.readFileBase64(filePath);
            if (cancelled) return;
            const bytes = base64ToUint8Array(b64);
            const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 65536));
            setTextContent(
              bytes.length > 65536
                ? `${decoded}\n\n... [prévia limitada aos primeiros 64 KB de ${formatBytes(bytes.length)}]`
                : decoded
            );
          }
        } else if (ARCHIVE_EXTS.has(ext)) {
          const info = await api.archiveInspect(filePath);
          if (!cancelled) setArchiveInfo(info);
        } else if (OFFICE_EXTS.has(ext)) {
          // Render REAL visual pages via native MS Office / LibreOffice into cached PDF!
          try {
            const renderedPdf = await api.renderOfficePreviewPdf(filePath);
            if (!cancelled && renderedPdf) {
              setOfficePreviewPdf(renderedPdf);
              return;
            }
          } catch {
            // Graceful fallback to structured OpenXML summary when Office is not installed
          }
          if (ext === "pptx" || ext === "docx" || ext === "xlsx") {
            try {
              const info = await api.archiveInspect(filePath);
              if (!cancelled) {
                if (ext === "pptx") {
                  const slides = info.entries.filter((e) =>
                    /^ppt\/slides\/slide\d+\.xml$/i.test(e.name)
                  ).length;
                  setOfficeSummary(
                    `Apresentação PowerPoint (.pptx) válida • ${slides} slide(s) • ${formatBytes(info.archive_size)}`
                  );
                } else if (ext === "xlsx") {
                  const sheets = info.entries.filter((e) =>
                    /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name)
                  ).length;
                  setOfficeSummary(
                    `Planilha Excel (.xlsx) válida • ${sheets} aba(s) • ${formatBytes(info.archive_size)}`
                  );
                } else {
                  const media = info.entries.filter((e) =>
                    e.name.toLowerCase().startsWith("word/media/")
                  ).length;
                  setOfficeSummary(
                    `Documento Word (.docx) válido${media > 0 ? ` • ${media} imagem(ns)` : ""} • ${formatBytes(info.archive_size)}`
                  );
                }
              }
            } catch {
              if (!cancelled) {
                setOfficeSummary(`Documento Office (.${ext}) pronto (${formatBytes(actualSize)})`);
              }
            }
          } else {
            setOfficeSummary(`Documento Office (.${ext}) pronto (${formatBytes(actualSize)})`);
          }
        }
      } catch (e) {
        if (!cancelled) setError(extractErrorMessage(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadPreview();
    return () => {
      cancelled = true;
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [filePath, ext, sizeBytes]);

  const csvRows = useMemo(
    () => (CSV_EXTS.has(ext) && textContent ? parseCsvSample(textContent, ext) : []),
    [ext, textContent]
  );

  // PDF OR Visually Rendered Office Document (.docx / .pptx / .xlsx) -> Full Adobe Page Viewer!
  const effectivePdfPath = ext === "pdf" ? filePath : officePreviewPdf;
  if (effectivePdfPath) {
    return (
      <>
        <div className="relative">
          <AdobePdfScrollViewer
            key={effectivePdfPath}
            pdfPath={effectivePdfPath}
            title={displayName}
            badge={badge}
            maxHeightClass={compactHeightClass}
          />
          <button
            type="button"
            onClick={() => setExpanded(true)}
            title="Expandir pré-visualização em tela cheia"
            className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] absolute bottom-3 right-4 shadow-md cursor-pointer z-10"
          >
            <Maximize2 className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
            Expandir
          </button>
        </div>

        {expanded && (
          <div
            onClick={() => setExpanded(false)}
            className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-5xl space-y-2"
            >
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
                >
                  <X className="w-4 h-4" />
                  Fechar pré-visualização
                </button>
              </div>
              <AdobePdfScrollViewer
                key={`${effectivePdfPath}_modal`}
                pdfPath={effectivePdfPath}
                title={displayName}
                badge={badge}
                maxHeightClass="max-h-[82vh]"
              />
            </div>
          </div>
        )}
      </>
    );
  }

  const renderInnerBody = (isModal: boolean) => {
    const heightCls = isModal ? "max-h-[76vh]" : compactHeightClass;

    if (loading) {
      return (
        <div className="py-12 flex items-center justify-center gap-2 text-xs text-sub">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-icon)]" />
          {OFFICE_EXTS.has(ext)
            ? "Renderizando visualização visual das páginas do documento Office..."
            : "Carregando pré-visualização..."}
        </div>
      );
    }

    if (error) {
      return (
        <div className="p-4 text-xs text-sub">
          Pré-visualização indisponível para este arquivo ({error}).
        </div>
      );
    }

    // Images
    if (IMAGE_EXTS.has(ext) && imgUrl) {
      return (
        <div
          className={`${heightCls} overflow-auto p-4 bg-zinc-200/70 dark:bg-[#0b0b10] flex items-center justify-center`}
        >
          <img
            src={imgUrl}
            alt={displayName}
            onLoad={(e) => {
              const el = e.currentTarget;
              setImgDims({ w: el.naturalWidth, h: el.naturalHeight });
            }}
            style={{
              transform: `scale(${imgZoom})`,
              transformOrigin: "center center",
            }}
            className="max-w-full max-h-[320px] object-contain rounded shadow-md bg-white/80 transition-transform"
          />
        </div>
      );
    }

    // Video
    if (VIDEO_EXTS.has(ext)) {
      return (
        <div className="p-4 bg-zinc-950/90 space-y-3 flex flex-col items-center">
          {mediaBlobUrl ? (
            <video
              src={mediaBlobUrl}
              controls
              className="w-full max-h-[320px] rounded-lg bg-black"
            />
          ) : (
            <div className="py-8 flex flex-col items-center gap-2 text-zinc-300 text-xs">
              <Film className="w-8 h-8 text-orange-400" />
              <span>Prévia de vídeo ({ext.toUpperCase()})</span>
            </div>
          )}
          {mediaInfo && (
            <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-zinc-300 tabular-nums">
              {mediaInfo.width && mediaInfo.height && (
                <span>
                  {mediaInfo.width} × {mediaInfo.height}
                </span>
              )}
              {mediaInfo.video_codec && <span>Codec: {mediaInfo.video_codec.toUpperCase()}</span>}
              {mediaInfo.duration_sec > 0 && <span>{mediaInfo.duration_sec.toFixed(1)}s</span>}
              {mediaInfo.fps && <span>{mediaInfo.fps} fps</span>}
            </div>
          )}
        </div>
      );
    }

    // Audio
    if (AUDIO_EXTS.has(ext)) {
      return (
        <div className="p-5 surface-subtle flex flex-col items-center gap-3">
          <div className="flex items-center gap-2 text-xs font-medium text-main">
            <Music className="w-4 h-4 text-[var(--accent-icon)]" />
            {displayName}
          </div>
          {mediaBlobUrl ? (
            <audio src={mediaBlobUrl} controls className="w-full max-w-md" />
          ) : (
            <span className="text-xs text-muted">Áudio pronto para reprodução / download</span>
          )}
        </div>
      );
    }

    // HTML live visual render
    if (HTML_EXTS.has(ext) && textContent !== null) {
      return (
        <iframe
          title={displayName}
          sandbox=""
          srcDoc={textContent}
          className={`w-full ${isModal ? "h-[74vh]" : "h-[300px]"} bg-white border-0 block`}
        />
      );
    }

    // CSV / TSV table
    if (CSV_EXTS.has(ext) && csvRows.length > 0) {
      return (
        <div className={`${heightCls} overflow-auto`}>
          <table className="w-full text-[11px] text-left border-collapse">
            <thead className="sticky top-0 surface-subtle border-b border-subtle">
              <tr>
                {csvRows[0].map((h, i) => (
                  <th key={i} className="px-3 py-2 font-semibold text-main whitespace-nowrap">
                    {h || `Col ${i + 1}`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {csvRows.slice(1).map((row, ri) => (
                <tr key={ri} className="hover:bg-[var(--bg-hover)]">
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-3 py-1.5 text-sub whitespace-nowrap max-w-[240px] truncate">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    // Plain text / Markdown / JSON / YAML / XML
    if (TEXT_EXTS.has(ext) && textContent !== null) {
      return (
        <pre
          className={`${heightCls} overflow-auto p-4 text-[11px] font-mono text-main surface-subtle whitespace-pre-wrap break-words selectable`}
        >
          {textContent}
        </pre>
      );
    }

    // Archive file tree
    if (ARCHIVE_EXTS.has(ext) && archiveInfo) {
      return (
        <div className="space-y-2 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-sub px-1 tabular-nums">
            <span>
              <strong className="text-main">{archiveInfo.file_count}</strong> item(ns) no pacote{" "}
              <strong className="text-main">{archiveInfo.format.toUpperCase()}</strong>
            </span>
            <span>
              Original: {formatBytes(archiveInfo.total_uncompressed)} • Compactado:{" "}
              <strong className="text-main">{formatBytes(archiveInfo.archive_size)}</strong>
            </span>
          </div>
          <div className={`${heightCls} overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-subtle`}>
            {archiveInfo.entries.slice(0, 120).map((entry) => (
              <div
                key={entry.name}
                className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="truncate text-main font-mono">{entry.name}</span>
                <span className="text-muted tabular-nums shrink-0">
                  {entry.is_dir ? "Pasta" : formatBytes(entry.size_bytes)}
                </span>
              </div>
            ))}
            {archiveInfo.entries.length > 120 && (
              <div className="px-3 py-1.5 text-[11px] text-muted text-center">
                +{archiveInfo.entries.length - 120} arquivo(s) adicional(is)
              </div>
            )}
          </div>
        </div>
      );
    }

    // Office document card (.docx / .pptx / .xlsx)
    if (OFFICE_EXTS.has(ext)) {
      const Icon =
        ext.startsWith("ppt")
          ? Presentation
          : ext.startsWith("xls")
          ? FileSpreadsheet
          : FileText;
      return (
        <div className="p-5 surface-subtle flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl pill-accent flex items-center justify-center shrink-0">
            <Icon className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-main truncate">{displayName}</div>
            <div className="text-[11px] text-sub mt-0.5">
              {officeSummary ?? `Documento Office (.${ext.toUpperCase()}) validado e pronto`}
            </div>
          </div>
        </div>
      );
    }

    // Generic fallback file summary
    return (
      <div className="p-4 surface-subtle flex items-center gap-3 text-xs">
        <FileText className="w-5 h-5 text-[var(--accent-icon)] shrink-0" />
        <div className="min-w-0">
          <div className="font-semibold text-main truncate">{displayName}</div>
          <div className="text-[11px] text-muted truncate">
            {ext ? `.${ext.toUpperCase()}` : "Arquivo"}
            {sizeBytes ? ` • ${formatBytes(sizeBytes)}` : ""}
          </div>
        </div>
      </div>
    );
  };

  const canExpand =
    IMAGE_EXTS.has(ext) ||
    HTML_EXTS.has(ext) ||
    CSV_EXTS.has(ext) ||
    TEXT_EXTS.has(ext) ||
    ARCHIVE_EXTS.has(ext);

  const HeaderIcon = IMAGE_EXTS.has(ext)
    ? ImageIcon
    : ARCHIVE_EXTS.has(ext)
    ? Archive
    : VIDEO_EXTS.has(ext)
    ? Film
    : AUDIO_EXTS.has(ext)
    ? Music
    : TEXT_EXTS.has(ext) || HTML_EXTS.has(ext)
    ? FileCode2
    : FileText;

  return (
    <>
      <div className="surface-card rounded-2xl overflow-hidden">
        <div className="px-3.5 py-2 border-b border-subtle surface-subtle flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <HeaderIcon className="w-3.5 h-3.5 text-[var(--accent-icon)] shrink-0" />
            <span className="text-xs font-semibold text-main truncate max-w-[260px]" title={displayName}>
              {displayName}
            </span>
            {badge && (
              <span className="pill-accent px-2 py-0.5 rounded-md text-[10px] font-semibold shrink-0">
                {badge}
              </span>
            )}
            {imgDims && (
              <span className="text-[11px] text-muted tabular-nums shrink-0">
                {imgDims.w} × {imgDims.h} px
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {IMAGE_EXTS.has(ext) && imgUrl && (
              <>
                <button
                  type="button"
                  disabled={imgZoom <= 0.5}
                  onClick={() => setImgZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
                  className="btn-secondary p-1 rounded-md disabled:opacity-35 cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] text-sub tabular-nums w-9 text-center">
                  {Math.round(imgZoom * 100)}%
                </span>
                <button
                  type="button"
                  disabled={imgZoom >= 2}
                  onClick={() => setImgZoom((z) => Math.min(2, +(z + 0.25).toFixed(2)))}
                  className="btn-secondary p-1 rounded-md disabled:opacity-35 cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {canExpand && (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                title="Expandir pré-visualização"
                className="btn-secondary inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                Expandir
              </button>
            )}
          </div>
        </div>

        {renderInnerBody(false)}
      </div>

      {expanded && (
        <div
          onClick={() => setExpanded(false)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-elevated w-full max-w-5xl rounded-2xl overflow-hidden shadow-2xl border border-[var(--border-strong)]"
          >
            <div className="px-4 py-3 border-b border-subtle flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <HeaderIcon className="w-4 h-4 text-[var(--accent-icon)] shrink-0" />
                <span className="text-xs font-bold text-main truncate">{displayName}</span>
                {badge && (
                  <span className="pill-accent px-2 py-0.5 rounded text-[10px] font-semibold">
                    {badge}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="btn-secondary inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
              >
                <X className="w-4 h-4" />
                Fechar
              </button>
            </div>
            {renderInnerBody(true)}
          </div>
        </div>
      )}
    </>
  );
};
