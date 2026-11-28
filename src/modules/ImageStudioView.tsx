import React, { useEffect, useState } from "react";
import { Image as ImageIcon, Loader2, SlidersHorizontal } from "lucide-react";
import type { FileEntryInfo, ImageProcessOptions, JobTelemetry } from "@/types/pandora";
import { api, extractErrorMessage, pickFiles } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { BatchProgressBar } from "@/components/SkeletonLoader";

interface ImageStudioViewProps {
  initialFiles?: FileEntryInfo[];
  onConsumeInitialFiles?: () => void;
  onJobDone: () => void;
}

export const ImageStudioView: React.FC<ImageStudioViewProps> = ({
  initialFiles,
  onConsumeInitialFiles,
  onJobDone,
}) => {
  const { pushJobToast } = useToasts();
  const [files, setFiles] = useState<FileEntryInfo[]>([]);

  useEffect(() => {
    if (initialFiles && initialFiles.length > 0) {
      setFiles(initialFiles);
      onConsumeInitialFiles?.();
    }
  }, [initialFiles, onConsumeInitialFiles]);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const [opts, setOpts] = useState<ImageProcessOptions>({
    target_format: "keep",
    quality: 82,
    png_level: 4,
    max_width: null,
    max_height: null,
    aspect_crop: null,
    rotate_deg: 0,
    flip_horizontal: false,
    flip_vertical: false,
    grayscale: false,
    scan_enhance: false,
    strip_metadata: true,
    output_dir: null,
    suffix: "_otimizado",
  });

  const applyPreset = (name: string) => {
    setActivePreset(name);
    switch (name) {
      case "whatsapp":
        setOpts((o) => ({
          ...o,
          target_format: "jpg",
          quality: 80,
          max_width: 1600,
          max_height: 1600,
          aspect_crop: null,
          scan_enhance: false,
          strip_metadata: true,
          suffix: "_envio",
        }));
        break;
      case "webp":
        setOpts((o) => ({
          ...o,
          target_format: "webp",
          max_width: 1920,
          max_height: null,
          scan_enhance: false,
          strip_metadata: true,
          suffix: "_web",
        }));
        break;
      case "oxipng":
        setOpts((o) => ({
          ...o,
          target_format: "png",
          png_level: 5,
          max_width: null,
          max_height: null,
          scan_enhance: false,
          strip_metadata: true,
          suffix: "_png",
        }));
        break;
      case "ico":
        setOpts((o) => ({
          ...o,
          target_format: "ico",
          aspect_crop: "1:1",
          max_width: null,
          max_height: null,
          scan_enhance: false,
          suffix: "_icone",
        }));
        break;
      case "scanner":
        setOpts((o) => ({
          ...o,
          target_format: "jpg",
          quality: 86,
          scan_enhance: true,
          strip_metadata: true,
          suffix: "_scan",
        }));
        break;
      case "3x4":
        setOpts((o) => ({
          ...o,
          target_format: "jpg",
          quality: 92,
          aspect_crop: "3:4",
          max_width: 600,
          max_height: 800,
          scan_enhance: false,
          suffix: "_3x4",
        }));
        break;
    }
  };

  const handleRun = async () => {
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const res = await api.imageProcessBatch(
        files.map((f) => f.path),
        opts
      );
      setJob(res);
      pushJobToast(res);
      onJobDone();
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2.5">
        <ImageIcon className="w-5 h-5 text-[var(--accent-icon)]" />
        <h1 className="text-lg font-semibold text-main">Converter e Comprimir Imagens</h1>
      </div>

      {busy && (
        <BatchProgressBar
          label={`Processando ${files.length} imagem(ns)...`}
          current={1}
          total={1}
          indeterminate
        />
      )}

      <JobResultBanner job={job} error={error} onDismiss={() => { setJob(null); setError(null); }} />

      {!job && (
        <>
      <div className="flex flex-wrap gap-1.5">
        {[
          ["whatsapp", "Envio leve"],
          ["oxipng", "PNG sem perda"],
          ["webp", "WebP"],
          ["ico", "Ícone Windows (.ico)"],
          ["scanner", "Documento (Scanner)"],
          ["3x4", "Foto 3×4"],
        ].map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => applyPreset(id)}
            className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
              activePreset === id ? "tab-btn-active" : "tab-btn"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <DropZoneCard
        title="Selecionar imagens"
        files={files}
        onChange={setFiles}
        multiple
        filters={[
          { name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "tiff", "tif", "gif", "ico", "tga"] },
        ]}
      >
        <div className="surface-card rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div>
          <label className="text-[11px] text-muted block mb-1">Formato</label>
          <select
            value={opts.target_format}
            onChange={(e) => setOpts({ ...opts, target_format: e.target.value })}
            className="field-input w-full px-3 py-2"
          >
            <option value="keep">Manter original</option>
            <option value="jpg">JPG</option>
            <option value="png">PNG (Otimizado)</option>
            <option value="webp">WebP</option>
            <option value="ico">Ícone Windows (.ico)</option>
            <option value="bmp">BMP</option>
            <option value="tiff">TIFF</option>
            <option value="gif">GIF</option>
          </select>
        </div>

        <div>
          <label className="text-[11px] text-muted block mb-1 tabular-nums">
            Qualidade ({opts.quality}%)
          </label>
          <input
            type="range"
            min="30"
            max="100"
            value={opts.quality}
            onChange={(e) => setOpts({ ...opts, quality: parseInt(e.target.value, 10) })}
            className="w-full accent-orange-500 mt-2"
          />
        </div>

        <div>
          <label className="text-[11px] text-muted block mb-1">Proporção de corte</label>
          <select
            value={opts.aspect_crop ?? "none"}
            onChange={(e) =>
              setOpts({ ...opts, aspect_crop: e.target.value === "none" ? null : e.target.value })
            }
            className="field-input w-full px-3 py-2"
          >
            <option value="none">Original</option>
            <option value="1:1">1:1 (Quadrado)</option>
            <option value="3:4">3:4 (Documento)</option>
            <option value="16:9">16:9 (Widescreen)</option>
            <option value="4:3">4:3</option>
          </select>
        </div>

        <div>
          <label className="text-[11px] text-muted block mb-1">Largura máxima (px)</label>
          <input
            type="number"
            placeholder="Original"
            value={opts.max_width ?? ""}
            onChange={(e) =>
              setOpts({ ...opts, max_width: e.target.value ? parseInt(e.target.value, 10) : null })
            }
            className="field-input w-full px-3 py-2"
          />
        </div>

        <div>
          <label className="text-[11px] text-muted block mb-1">Rotação</label>
          <select
            value={opts.rotate_deg}
            onChange={(e) => setOpts({ ...opts, rotate_deg: parseInt(e.target.value, 10) })}
            className="field-input w-full px-3 py-2"
          >
            <option value={0}>0°</option>
            <option value={90}>90° horário</option>
            <option value={180}>180°</option>
            <option value={270}>90° anti-horário</option>
          </select>
        </div>

        <div>
          <label className="text-[11px] text-muted block mb-1">Pasta de saída</label>
          <div className="flex gap-1.5">
            <input
              type="text"
              readOnly
              value={opts.output_dir ?? "Mesma pasta"}
              className="field-input flex-1 px-3 py-2 truncate"
            />
            <button
              type="button"
              onClick={async () => {
                const d = await pickFiles({ directory: true, multiple: false, title: "Pasta de saída" });
                if (d[0]) setOpts({ ...opts, output_dir: d[0] });
              }}
              className="btn-secondary px-3 py-2 rounded-lg text-xs cursor-pointer"
            >
              Alterar
            </button>
          </div>
        </div>

        <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-subtle">
          <div className="flex flex-wrap gap-4 text-sub">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.strip_metadata}
                onChange={(e) => setOpts({ ...opts, strip_metadata: e.target.checked })}
                className="accent-orange-500"
              />
              Remover EXIF / GPS
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.scan_enhance}
                onChange={(e) => setOpts({ ...opts, scan_enhance: e.target.checked })}
                className="accent-orange-500"
              />
              Filtro Scanner
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.grayscale}
                onChange={(e) => setOpts({ ...opts, grayscale: e.target.checked })}
                className="accent-orange-500"
              />
              Preto e branco
            </label>
          </div>

          <button
            type="button"
            disabled={busy || files.length === 0}
            onClick={handleRun}
            className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <SlidersHorizontal className="w-4 h-4" />}
            Processar {files.length} imagem(ns)
          </button>
        </div>
      </div>
      </DropZoneCard>
        </>
      )}
    </div>
  );
};
