import React, { useEffect, useState } from "react";
import { AlertTriangle, Cpu, Film, Loader2, Scissors, SlidersHorizontal, Wand2 } from "lucide-react";
import type {
  FileEntryInfo,
  JobTelemetry,
  MediaInspectResult,
  SystemOverview,
} from "@/types/pandora";
import { api, extractErrorMessage, formatBytes } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { PandoraSelect } from "@/components/PandoraSelect";
import { BatchProgressBar } from "@/components/SkeletonLoader";

interface MediaStudioViewProps {
  overview: SystemOverview | null;
  initialFiles?: FileEntryInfo[];
  onConsumeInitialFiles?: () => void;
  onJobDone: () => void;
}

export const MediaStudioView: React.FC<MediaStudioViewProps> = ({
  overview,
  initialFiles,
  onConsumeInitialFiles,
  onJobDone,
}) => {
  const { pushJobToast } = useToasts();
  const [tab, setTab] = useState<"convert" | "lossless" | "gif">("convert");
  const [files, setFiles] = useState<FileEntryInfo[]>([]);

  useEffect(() => {
    if (initialFiles && initialFiles.length > 0) {
      setFiles(initialFiles.slice(0, 1));
      onConsumeInitialFiles?.();
    }
  }, [initialFiles, onConsumeInitialFiles]);
  const [probe, setProbe] = useState<MediaInspectResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [targetFormat, setTargetFormat] = useState("mp4");
  const [qualityPreset, setQualityPreset] = useState<"ultra" | "balanced" | "compact">("balanced");
  const [resolution, setResolution] = useState<"keep" | "1080" | "720" | "480">("keep");
  const [gpuMode, setGpuMode] = useState<"auto" | "cpu" | "nvenc" | "qsv" | "amf">("auto");
  const [targetMb, setTargetMb] = useState("");
  const [audioBitrate, setAudioBitrate] = useState(192);
  const [normalizeAudio, setNormalizeAudio] = useState(false);
  const [removeSilence, setRemoveSilence] = useState(false);
  const [stripMeta, setStripMeta] = useState(true);

  const [losslessOp, setLosslessOp] = useState<
    "trim" | "extract_audio" | "remove_audio" | "rotate_90" | "rotate_180" | "rotate_270"
  >("trim");
  const [startSec, setStartSec] = useState("0");
  const [endSec, setEndSec] = useState("15");

  const [gifStart, setGifStart] = useState("0");
  const [gifDur, setGifDur] = useState("6");
  const [gifFps, setGifFps] = useState(12);
  const [gifWidth, setGifWidth] = useState(480);

  const ffmpegReady = overview?.engines.find((e) => e.id === "ffmpeg")?.available ?? false;

  useEffect(() => {
    if (files[0] && ffmpegReady) {
      api.mediaProbe(files[0].path).then(setProbe).catch(() => setProbe(null));
    } else {
      setProbe(null);
    }
  }, [files, ffmpegReady]);

  const run = async (fn: () => Promise<JobTelemetry>) => {
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const res = await fn();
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
        <Film className="w-5 h-5 text-[var(--accent-icon)]" />
        <h1 className="text-lg font-semibold text-main">Converter Vídeo e Áudio</h1>
      </div>

      {!ffmpegReady ? (
        <div className="pill-accent rounded-xl p-3.5 flex items-start gap-2.5 text-xs">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>FFmpeg ausente:</strong> copie <code>ffmpeg.exe</code> e <code>ffprobe.exe</code> para{" "}
            <code>{overview?.base_dir}\engines</code>.
          </div>
        </div>
      ) : (
        <div className="banner-success px-3.5 py-2 rounded-lg flex flex-wrap items-center gap-3 text-xs">
          <Cpu className="w-4 h-4" />
          <span>FFmpeg ativo</span>
          {overview && overview.gpu_encoders.length > 0 && (
            <span className="font-semibold">GPU: {overview.gpu_encoders.join(", ")}</span>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {[
          ["convert", "Converter e Reduzir", <SlidersHorizontal className="w-3.5 h-3.5" key="c" />],
          ["lossless", "Cortar e Extrair", <Scissors className="w-3.5 h-3.5" key="l" />],
          ["gif", "Criar GIF", <Wand2 className="w-3.5 h-3.5" key="g" />],
        ].map(([id, label, icon]) => (
          <button
            key={String(id)}
            type="button"
            onClick={() => setTab(id as "convert" | "lossless" | "gif")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
              tab === id ? "tab-btn-active" : "tab-btn"
            }`}
          >
            {icon}
            {String(label)}
          </button>
        ))}
      </div>

      {busy && (
        <BatchProgressBar
          label="Processando vídeo / áudio..."
          current={1}
          total={1}
          indeterminate
        />
      )}

      <JobResultBanner job={job} error={error} onDismiss={() => { setJob(null); setError(null); }} />

      {!job && (
      <DropZoneCard
        title="Arquivo de vídeo ou áudio"
        files={files}
        onChange={setFiles}
        multiple={false}
        filters={[
          {
            name: "Mídia",
            extensions: ["mp4", "mkv", "mov", "avi", "webm", "wmv", "flv", "mp3", "wav", "flac", "aac", "m4a", "ogg", "opus"],
          },
        ]}
      >
        {probe && (
        <div className="px-4 py-2 rounded-lg surface-subtle text-xs text-sub flex flex-wrap gap-4 tabular-nums">
          <span>Duração: <strong className="text-main">{probe.duration_sec.toFixed(1)}s</strong></span>
          {probe.width && probe.height && (
            <span>Resolução: <strong className="text-main">{probe.width}×{probe.height}</strong></span>
          )}
          {probe.video_codec && <span>Vídeo: <strong className="text-main">{probe.video_codec}</strong></span>}
          {probe.audio_codec && <span>Áudio: <strong className="text-main">{probe.audio_codec}</strong></span>}
          <span>{formatBytes(probe.size_bytes)}</span>
        </div>
      )}

      {tab === "convert" && (
        <div className="surface-card rounded-xl p-4 space-y-4 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {[
              ["WhatsApp (15 MB)", () => { setTargetFormat("mp4"); setResolution("720"); setTargetMb("15"); }],
              ["E-mail (24 MB)", () => { setTargetFormat("mp4"); setResolution("720"); setTargetMb("24"); }],
              ["MP4 Padrão", () => { setTargetFormat("mp4"); setResolution("keep"); setTargetMb(""); }],
              ["Áudio MP3", () => { setTargetFormat("mp3"); setAudioBitrate(320); setTargetMb(""); }],
              ["Áudio FLAC", () => { setTargetFormat("flac"); setTargetMb(""); }],
            ].map(([label, fn]) => (
              <button
                key={String(label)}
                type="button"
                onClick={fn as () => void}
                className="btn-secondary px-3 py-1 rounded-lg text-xs cursor-pointer"
              >
                {String(label)}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="text-[11px] text-muted block mb-1">Formato</label>
              <PandoraSelect
                value={targetFormat}
                onChange={(val) => setTargetFormat(val)}
                options={[
                  { value: "mp4", label: "MP4 (H.264)", group: "Vídeo" },
                  { value: "mkv", label: "MKV", group: "Vídeo" },
                  { value: "webm", label: "WebM", group: "Vídeo" },
                  { value: "mov", label: "MOV", group: "Vídeo" },
                  { value: "avi", label: "AVI", group: "Vídeo" },
                  { value: "mp3", label: "MP3", group: "Áudio" },
                  { value: "aac", label: "AAC", group: "Áudio" },
                  { value: "wav", label: "WAV", group: "Áudio" },
                  { value: "flac", label: "FLAC", group: "Áudio" },
                  { value: "ogg", label: "OGG", group: "Áudio" },
                  { value: "opus", label: "OPUS", group: "Áudio" },
                ]}
                className="w-full"
              />
            </div>

            <div>
              <label className="text-[11px] text-muted block mb-1">Qualidade</label>
              <PandoraSelect
                value={qualityPreset}
                onChange={(val) => setQualityPreset(val as "ultra" | "balanced" | "compact")}
                options={[
                  { value: "ultra", label: "Alta" },
                  { value: "balanced", label: "Equilibrada" },
                  { value: "compact", label: "Compacta" },
                ]}
                className="w-full"
              />
            </div>

            <div>
              <label className="text-[11px] text-muted block mb-1">Resolução</label>
              <PandoraSelect
                value={resolution}
                onChange={(val) => setResolution(val as "keep" | "1080" | "720" | "480")}
                options={[
                  { value: "keep", label: "Original" },
                  { value: "1080", label: "1080p" },
                  { value: "720", label: "720p" },
                  { value: "480", label: "480p" },
                ]}
                className="w-full"
              />
            </div>

            <div>
              <label className="text-[11px] text-muted block mb-1">Tamanho alvo (MB)</label>
              <input
                type="number"
                step="1"
                min="1"
                value={targetMb}
                onChange={(e) => setTargetMb(e.target.value)}
                placeholder="Opcional"
                className="field-input w-full px-3 py-2"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-subtle">
            <div className="flex flex-wrap items-center gap-4 text-sub">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={normalizeAudio}
                  onChange={(e) => setNormalizeAudio(e.target.checked)}
                  className="accent-blue-600"
                />
                Normalizar volume
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeSilence}
                  onChange={(e) => setRemoveSilence(e.target.checked)}
                  className="accent-blue-600"
                />
                Remover silêncios
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stripMeta}
                  onChange={(e) => setStripMeta(e.target.checked)}
                  className="accent-blue-600"
                />
                Limpar metadados
              </label>
              <PandoraSelect
                value={gpuMode}
                onChange={(val) => setGpuMode(val as "auto" | "cpu" | "nvenc" | "qsv" | "amf")}
                options={[
                  { value: "auto", label: "GPU automática" },
                  { value: "cpu", label: "CPU" },
                  { value: "nvenc", label: "NVIDIA NVENC" },
                  { value: "qsv", label: "Intel QuickSync" },
                  { value: "amf", label: "AMD AMF" },
                ]}
                size="sm"
              />
            </div>

            <button
              type="button"
              disabled={busy || !files[0]}
              onClick={() =>
                run(() =>
                  api.mediaConvert(files[0].path, {
                    target_format: targetFormat,
                    quality_preset: qualityPreset,
                    resolution,
                    gpu_mode: gpuMode,
                    target_mb: targetMb.trim() ? parseFloat(targetMb) || null : null,
                    audio_bitrate_kbps: audioBitrate,
                    normalize_audio: normalizeAudio,
                    remove_silence: removeSilence,
                    strip_metadata: stripMeta,
                    output_path: null,
                  })
                )
              }
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Film className="w-4 h-4" />}
              Converter
            </button>
          </div>
        </div>
      )}

      {tab === "lossless" && (
        <div className="surface-card rounded-xl p-4 space-y-4 text-xs">
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
            {(
              [
                ["trim", "Cortar trecho"],
                ["extract_audio", "Extrair áudio"],
                ["remove_audio", "Remover áudio"],
                ["rotate_90", "Girar 90°"],
                ["rotate_180", "Girar 180°"],
                ["rotate_270", "Girar 270°"],
              ] as const
            ).map(([op, label]) => (
              <button
                key={op}
                type="button"
                onClick={() => setLosslessOp(op)}
                className={`p-2.5 rounded-lg text-left font-medium cursor-pointer ${
                  losslessOp === op ? "option-card-active" : "option-card"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {losslessOp === "trim" && (
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <label className="text-[11px] text-muted block mb-1">Início (s)</label>
                <input
                  type="number"
                  step="0.5"
                  value={startSec}
                  onChange={(e) => setStartSec(e.target.value)}
                  className="field-input w-24 px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="text-[11px] text-muted block mb-1">Fim (s)</label>
                <input
                  type="number"
                  step="0.5"
                  value={endSec}
                  onChange={(e) => setEndSec(e.target.value)}
                  className="field-input w-24 px-2.5 py-1.5"
                />
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy || !files[0]}
              onClick={() =>
                run(() =>
                  api.mediaLossless(files[0].path, {
                    operation: losslessOp,
                    start_sec: losslessOp === "trim" ? parseFloat(startSec) || 0 : null,
                    end_sec: losslessOp === "trim" ? parseFloat(endSec) || null : null,
                    output_path: null,
                  })
                )
              }
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scissors className="w-4 h-4" />}
              Executar
            </button>
          </div>
        </div>
      )}

      {tab === "gif" && (
        <div className="surface-card rounded-xl p-4 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="text-[11px] text-muted block mb-1">Início (s)</label>
            <input
              type="number"
              value={gifStart}
              onChange={(e) => setGifStart(e.target.value)}
              className="field-input w-full px-3 py-1.5"
            />
          </div>
          <div>
            <label className="text-[11px] text-muted block mb-1">Duração (s)</label>
            <input
              type="number"
              value={gifDur}
              onChange={(e) => setGifDur(e.target.value)}
              className="field-input w-full px-3 py-1.5"
            />
          </div>
          <div>
            <label className="text-[11px] text-muted block mb-1 tabular-nums">FPS ({gifFps})</label>
            <input
              type="range"
              min="6"
              max="25"
              value={gifFps}
              onChange={(e) => setGifFps(parseInt(e.target.value, 10))}
              className="w-full accent-blue-600 mt-1.5"
            />
          </div>
          <div>
            <label className="text-[11px] text-muted block mb-1">Largura (px)</label>
            <input
              type="number"
              value={gifWidth}
              onChange={(e) => setGifWidth(parseInt(e.target.value, 10) || 480)}
              className="field-input w-full px-3 py-1.5"
            />
          </div>
          <div className="col-span-2 md:col-span-4 flex justify-end">
            <button
              type="button"
              disabled={busy || !files[0]}
              onClick={() =>
                run(() =>
                  api.mediaToGif({
                    inputPath: files[0].path,
                    startSec: parseFloat(gifStart) || 0,
                    durationSec: parseFloat(gifDur) || 6,
                    fps: gifFps,
                    width: gifWidth,
                    outputPath: null,
                  })
                )
              }
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
              Gerar GIF
            </button>
          </div>
        </div>
      )}
      </DropZoneCard>
      )}
    </div>
  );
};
