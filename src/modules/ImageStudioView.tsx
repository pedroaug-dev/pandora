import React, { useEffect, useState } from "react";
import { Image as ImageIcon, Loader2, SlidersHorizontal } from "lucide-react";
import type { FileEntryInfo, ImageProcessOptions, JobTelemetry } from "@/types/pandora";
import { api, extractErrorMessage } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { PandoraSelect } from "@/components/PandoraSelect";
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
          <PandoraSelect
            value={opts.target_format}
            onChange={(val) => setOpts({ ...opts, target_format: val })}
            options={[
              { value: "keep", label: "Manter original" },
              { value: "jpg", label: "JPG" },
              { value: "png", label: "PNG (Otimizado)" },
              { value: "webp", label: "WebP" },
              { value: "ico", label: "Ícone Windows (.ico)" },
              { value: "bmp", label: "BMP" },
              { value: "tiff", label: "TIFF" },
              { value: "gif", label: "GIF" },
            ]}
            className="w-full"
          />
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
            className="w-full accent-blue-600 mt-2"
          />
        </div>

        <div>
          <label className="text-[11px] text-muted block mb-1">Proporção de corte</label>
          <PandoraSelect
            value={opts.aspect_crop ?? "none"}
            onChange={(val) =>
              setOpts({ ...opts, aspect_crop: val === "none" ? null : val })
            }
            options={[
              { value: "none", label: "Original" },
              { value: "1:1", label: "1:1 (Quadrado)" },
              { value: "3:4", label: "3:4 (Documento)" },
              { value: "16:9", label: "16:9 (Widescreen)" },
              { value: "4:3", label: "4:3" },
            ]}
            className="w-full"
          />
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
          <PandoraSelect
            value={String(opts.rotate_deg)}
            onChange={(val) => setOpts({ ...opts, rotate_deg: parseInt(val, 10) })}
            options={[
              { value: "0", label: "0°" },
              { value: "90", label: "90° horário" },
              { value: "180", label: "180°" },
              { value: "270", label: "90° anti-horário" },
            ]}
            className="w-full"
          />
        </div>

        <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-subtle">
          <div className="flex flex-wrap gap-4 text-sub">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.strip_metadata}
                onChange={(e) => setOpts({ ...opts, strip_metadata: e.target.checked })}
                className="accent-blue-600"
              />
              Remover EXIF / GPS
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.scan_enhance}
                onChange={(e) => setOpts({ ...opts, scan_enhance: e.target.checked })}
                className="accent-blue-600"
              />
              Filtro Scanner
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.grayscale}
                onChange={(e) => setOpts({ ...opts, grayscale: e.target.checked })}
                className="accent-blue-600"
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
