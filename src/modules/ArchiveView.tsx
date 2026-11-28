import React, { useEffect, useState } from "react";
import { Archive, Eye, FolderOutput, Loader2, Lock } from "lucide-react";
import type { ArchiveInspectResult, FileEntryInfo, JobTelemetry } from "@/types/pandora";
import {
  api,
  extractErrorMessage,
  formatBytes,
  pickFiles,
  pickSaveFile,
} from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { BatchProgressBar } from "@/components/SkeletonLoader";

interface ArchiveViewProps {
  initialTab?: string;
  initialFiles?: FileEntryInfo[];
  onConsumeInitialFiles?: () => void;
  onJobDone: () => void;
}

export const ArchiveView: React.FC<ArchiveViewProps> = ({
  initialTab,
  initialFiles,
  onConsumeInitialFiles,
  onJobDone,
}) => {
  const { pushJobToast } = useToasts();
  const [tab, setTab] = useState<"create" | "extract">(
    initialTab === "extract" ? "extract" : "create"
  );
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [files, setFiles] = useState<FileEntryInfo[]>([]);
  const [format, setFormat] = useState<"zip" | "7z" | "tar.gz">("zip");
  const [level, setLevel] = useState(9);
  const [semanticOptimize, setSemanticOptimize] = useState(true);
  const [semanticQuality, setSemanticQuality] = useState(80);
  const [password, setPassword] = useState("");
  const [encryptionMode, setEncryptionMode] = useState<"zipcrypto" | "aes256">("zipcrypto");
  const [splitMb, setSplitMb] = useState("");

  const [archiveFile, setArchiveFile] = useState<FileEntryInfo[]>([]);
  const [extractPwd, setExtractPwd] = useState("");
  const [inspectData, setInspectData] = useState<ArchiveInspectResult | null>(null);

  useEffect(() => {
    if (initialTab === "extract" || initialTab === "create") setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (initialFiles && initialFiles.length > 0) {
      if (initialTab === "extract") {
        setArchiveFile(initialFiles.slice(0, 1));
      } else {
        setFiles(initialFiles);
      }
      onConsumeInitialFiles?.();
    }
  }, [initialFiles, initialTab, onConsumeInitialFiles]);

  const handleCreate = async () => {
    const out = await pickSaveFile({
      title: "Salvar arquivo compactado",
      defaultPath: `arquivo.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format === "tar.gz" ? "gz" : format] }],
    });
    if (!out) return;

    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const res = await api.archiveCreate(
        files.map((f) => f.path),
        {
          format,
          compression_level: level,
          password: format === "zip" && password.trim() ? password.trim() : null,
          encryption_mode: format === "zip" && password.trim() ? encryptionMode : null,
          semantic_optimize: semanticOptimize,
          semantic_jpeg_quality: semanticQuality,
          split_volume_mb: splitMb.trim() ? parseFloat(splitMb) || null : null,
          output_path: out,
        }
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

  const handleInspect = async () => {
    if (!archiveFile[0]) return;
    setBusy(true);
    setError(null);
    try {
      setInspectData(await api.archiveInspect(archiveFile[0].path));
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleExtract = async () => {
    if (!archiveFile[0]) return;
    const dirs = await pickFiles({ directory: true, multiple: false, title: "Pasta de destino" });
    if (!dirs[0]) return;
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const res = await api.archiveExtract(archiveFile[0].path, dirs[0], extractPwd.trim() || null);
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
        <Archive className="w-5 h-5 text-[var(--accent-icon)]" />
        <h1 className="text-lg font-semibold text-main">Compactar e Extrair Arquivos</h1>
      </div>

      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={() => setTab("create")}
          className={`px-3.5 py-1.5 rounded-lg text-xs cursor-pointer ${
            tab === "create" ? "tab-btn-active" : "tab-btn"
          }`}
        >
          Compactar
        </button>
        <button
          type="button"
          onClick={() => setTab("extract")}
          className={`px-3.5 py-1.5 rounded-lg text-xs cursor-pointer ${
            tab === "extract" ? "tab-btn-active" : "tab-btn"
          }`}
        >
          Extrair e Visualizar
        </button>
      </div>

      {busy && (
        <BatchProgressBar
          label={tab === "create" ? "Compactando arquivos..." : "Processando arquivo compactado..."}
          current={1}
          total={1}
          indeterminate
        />
      )}

      <JobResultBanner job={job} error={error} onDismiss={() => { setJob(null); setError(null); }} />

      {!job && (tab === "create" ? (
        <DropZoneCard
          title="Arquivos ou pastas"
          files={files}
          onChange={setFiles}
          multiple
          allowFolders
        >
          <div className="surface-card rounded-xl p-4 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-4 p-3 rounded-lg pill-accent">
              <label className="inline-flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={semanticOptimize}
                  onChange={(e) => setSemanticOptimize(e.target.checked)}
                  className="accent-orange-500"
                />
                <div>
                  <div className="font-semibold text-main">Otimização inteligente</div>
                  <div className="text-[11px] text-sub">
                    Comprime imagens e PDFs internamente antes de gerar o pacote
                  </div>
                </div>
              </label>
              {semanticOptimize && (
                <div className="text-sub tabular-nums">
                  Qualidade interna: <strong className="text-main">{semanticQuality}%</strong>
                  <input
                    type="range"
                    min="55"
                    max="92"
                    value={semanticQuality}
                    onChange={(e) => setSemanticQuality(parseInt(e.target.value, 10))}
                    className="ml-2 align-middle accent-orange-500"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className="text-[11px] text-muted block mb-1">Formato</label>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as "zip" | "7z" | "tar.gz")}
                  className="field-input w-full px-3 py-2"
                >
                  <option value="zip">ZIP (Universal)</option>
                  <option value="7z">7Z (Máxima compressão)</option>
                  <option value="tar.gz">TAR.GZ</option>
                </select>
              </div>

              <div>
                <label className="text-[11px] text-muted block mb-1">Nível ({level}/9)</label>
                <input
                  type="range"
                  min="1"
                  max="9"
                  value={level}
                  onChange={(e) => setLevel(parseInt(e.target.value, 10))}
                  className="w-full mt-2 accent-orange-500"
                />
              </div>

              <div>
                <label className="text-[11px] text-muted flex items-center gap-1 mb-1">
                  <Lock className="w-3 h-3" /> Senha (ZIP)
                </label>
                <input
                  type="password"
                  disabled={format !== "zip"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Opcional"
                  className="field-input w-full px-3 py-2"
                />
                {format === "zip" && password.trim().length > 0 && (
                  <select
                    value={encryptionMode}
                    onChange={(e) =>
                      setEncryptionMode(e.target.value as "zipcrypto" | "aes256")
                    }
                    className="field-input w-full px-2 py-1 mt-1.5 text-[11px]"
                  >
                    <option value="zipcrypto">Compatível com Windows Explorer (padrão)</option>
                    <option value="aes256">AES-256 (extrair via Pandora / 7-Zip / WinRAR)</option>
                  </select>
                )}
              </div>

              <div>
                <label className="text-[11px] text-muted block mb-1">Dividir em partes (MB)</label>
                <input
                  type="number"
                  step="5"
                  min="1"
                  value={splitMb}
                  onChange={(e) => setSplitMb(e.target.value)}
                  placeholder="Opcional"
                  className="field-input w-full px-3 py-2"
                />
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                disabled={busy || files.length === 0}
                onClick={handleCreate}
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Archive className="w-4 h-4" />}
                Compactar arquivos
              </button>
            </div>
          </div>
        </DropZoneCard>
      ) : (
        <DropZoneCard
          title="Selecionar arquivo compactado"
          files={archiveFile}
          onChange={(f) => {
            setArchiveFile(f);
            setInspectData(null);
          }}
          multiple={false}
          filters={[{ name: "Compactados", extensions: ["zip", "7z", "gz", "tgz"] }]}
        >
          <div className="surface-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <input
              type="password"
              value={extractPwd}
              onChange={(e) => setExtractPwd(e.target.value)}
              placeholder="Senha (se protegido)"
              className="field-input w-64 px-3 py-2"
            />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy || !archiveFile[0]}
                onClick={handleInspect}
                className="btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                Visualizar conteúdo
              </button>
              <button
                type="button"
                disabled={busy || !archiveFile[0]}
                onClick={handleExtract}
                className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                <FolderOutput className="w-3.5 h-3.5" />
                Extrair
              </button>
            </div>
          </div>

          {inspectData && (
            <div className="surface-card rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap gap-4 text-xs text-sub tabular-nums">
                <span>Formato: <strong className="text-main">{inspectData.format}</strong></span>
                <span>Arquivos: <strong className="text-main">{inspectData.file_count}</strong></span>
                <span>Original: <strong className="text-main">{formatBytes(inspectData.total_uncompressed)}</strong></span>
                <span>Compactado: <strong className="text-main">{formatBytes(inspectData.archive_size)}</strong></span>
              </div>
              <div className="max-h-56 overflow-y-auto space-y-1 text-xs font-mono">
                {inspectData.entries.map((e, i) => (
                  <div key={i} className="flex justify-between px-2.5 py-1 rounded surface-subtle text-sub">
                    <span className="truncate">{e.name}</span>
                    <span className="text-muted shrink-0 ml-2 tabular-nums">{formatBytes(e.size_bytes)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </DropZoneCard>
      ))}
    </div>
  );
};
