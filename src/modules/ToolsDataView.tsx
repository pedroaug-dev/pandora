import React, { useEffect, useState } from "react";
import {
  Clipboard,
  CopyCheck,
  Database,
  FileSearch,
  FolderSearch,
  Loader2,
  QrCode,
  ScanText,
  Shield,
  TextCursorInput,
  Trash2,
  Wrench,
} from "lucide-react";
import type {
  BatchRenameOptions,
  BatchRenamePreview,
  DuplicateScanResult,
  FileEntryInfo,
  JobTelemetry,
  OcrResult,
  QrGenerateResult,
} from "@/types/pandora";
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
import { PandoraSelect } from "@/components/PandoraSelect";
import { BatchProgressBar } from "@/components/SkeletonLoader";

type ToolTab = "data" | "ocr" | "privacy" | "duplicates" | "rename" | "qr";

interface ToolsDataViewProps {
  initialTab?: string;
  initialFiles?: FileEntryInfo[];
  onConsumeInitialFiles?: () => void;
  onJobDone: () => void;
}

export const ToolsDataView: React.FC<ToolsDataViewProps> = ({
  initialTab,
  initialFiles,
  onConsumeInitialFiles,
  onJobDone,
}) => {
  const { pushJobToast } = useToasts();
  const [tab, setTab] = useState<ToolTab>((initialTab as ToolTab) || "data");
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [dataFiles, setDataFiles] = useState<FileEntryInfo[]>([]);
  const [dataTarget, setDataTarget] = useState<"xlsx" | "csv" | "json" | "yaml" | "xml" | "md" | "html">("xlsx");
  const [excelBom, setExcelBom] = useState(true);

  const [ocrFiles, setOcrFiles] = useState<FileEntryInfo[]>([]);
  const [ocrLangs, setOcrLangs] = useState<string[]>(["auto"]);
  const [ocrLang, setOcrLang] = useState("auto");
  const [ocrResult, setOcrResult] = useState<OcrResult | null>(null);

  const [privFiles, setPrivFiles] = useState<FileEntryInfo[]>([]);

  const [dupDir, setDupDir] = useState("");
  const [dupMinKb, setDupMinKb] = useState(10);
  const [dupScan, setDupScan] = useState<DuplicateScanResult | null>(null);
  const [selectedDups, setSelectedDups] = useState<Set<string>>(new Set());

  const [renFiles, setRenFiles] = useState<FileEntryInfo[]>([]);
  const [renOpts, setRenOpts] = useState<BatchRenameOptions>({
    prefix: "",
    suffix: "",
    find_text: "",
    replace_text: "",
    use_regex: false,
    case_mode: "keep",
    add_numbering: false,
    start_number: 1,
    pad_digits: 3,
  });
  const [renPreview, setRenPreview] = useState<BatchRenamePreview[]>([]);

  const [qrPayload, setQrPayload] = useState("https://");
  const [qrResult, setQrResult] = useState<QrGenerateResult | null>(null);

  useEffect(() => {
    if (initialTab) setTab(initialTab as ToolTab);
  }, [initialTab]);

  useEffect(() => {
    if (initialFiles && initialFiles.length > 0) {
      if (initialTab === "ocr") setOcrFiles(initialFiles.slice(0, 1));
      else if (initialTab === "privacy") setPrivFiles(initialFiles);
      else if (initialTab === "rename") setRenFiles(initialFiles);
      else setDataFiles(initialFiles.slice(0, 1));
      onConsumeInitialFiles?.();
    }
  }, [initialFiles, initialTab, onConsumeInitialFiles]);

  useEffect(() => {
    api.ocrListLanguages().then((l) => setOcrLangs(["auto", ...l.filter((x) => x !== "auto")])).catch(() => {});
  }, []);

  useEffect(() => {
    if (renFiles.length === 0) {
      setRenPreview([]);
      return;
    }
    api
      .renamePreview(
        renFiles.map((f) => f.path),
        renOpts
      )
      .then(setRenPreview)
      .catch((e) => setError(extractErrorMessage(e)));
  }, [renFiles, renOpts]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const tabs: Array<{ id: ToolTab; label: string; icon: React.ReactNode }> = [
    { id: "data", label: "Planilhas e Dados", icon: <Database className="w-3.5 h-3.5" /> },
    { id: "ocr", label: "Extrair Texto (OCR)", icon: <ScanText className="w-3.5 h-3.5" /> },
    { id: "privacy", label: "Remover Dados Ocultos", icon: <Shield className="w-3.5 h-3.5" /> },
    { id: "duplicates", label: "Arquivos Duplicados", icon: <FileSearch className="w-3.5 h-3.5" /> },
    { id: "rename", label: "Renomear em Lote", icon: <TextCursorInput className="w-3.5 h-3.5" /> },
    { id: "qr", label: "Gerar QR Code", icon: <QrCode className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2.5">
        <Wrench className="w-5 h-5 text-[var(--accent-icon)]" />
        <h1 className="text-lg font-semibold text-main">Utilitários</h1>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => { setTab(t.id); setError(null); }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
              tab === t.id ? "tab-btn-active" : "tab-btn"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {toast && (
        <div className="banner-success px-4 py-2.5 rounded-xl text-xs font-medium">{toast}</div>
      )}

      {busy && (
        <BatchProgressBar
          label="Processando operação..."
          current={1}
          total={1}
          indeterminate
        />
      )}

      <JobResultBanner job={job} error={error} onDismiss={() => { setJob(null); setError(null); }} />

      {!job && (
        <>
      {tab === "data" && (
        <DropZoneCard
          title="Converter CSV, Excel, JSON ou YAML"
          subtitle="Corrige acentuação automaticamente"
          files={dataFiles}
          onChange={setDataFiles}
          multiple={false}
          filters={[{ name: "Dados", extensions: ["csv", "tsv", "xlsx", "xls", "ods", "json", "yaml", "yml"] }]}
        >
          <div className="surface-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sub">Formato de saída:</span>
              <PandoraSelect
                value={dataTarget}
                onChange={(val) => setDataTarget(val as typeof dataTarget)}
                options={[
                  { value: "xlsx", label: "Excel (.xlsx)" },
                  { value: "csv", label: "CSV" },
                  { value: "json", label: "JSON" },
                  { value: "yaml", label: "YAML" },
                  { value: "xml", label: "XML" },
                  { value: "md", label: "Markdown" },
                  { value: "html", label: "Tabela HTML" },
                ]}
                className="min-w-[160px]"
              />
              {dataTarget === "csv" && (
                <label className="inline-flex items-center gap-2 text-sub cursor-pointer">
                  <input
                    type="checkbox"
                    checked={excelBom}
                    onChange={(e) => setExcelBom(e.target.checked)}
                    className="accent-blue-600"
                  />
                  UTF-8 BOM (Excel)
                </label>
              )}
            </div>
            <button
              type="button"
              disabled={busy || !dataFiles[0]}
              onClick={async () => {
                setBusy(true);
                setError(null);
                setJob(null);
                try {
                  const res = await api.dataConvert(dataFiles[0].path, {
                    target_format: dataTarget,
                    csv_delimiter: null,
                    excel_utf8_bom: excelBom,
                    output_path: null,
                  });
                  setJob(res);
                  pushJobToast(res);
                  onJobDone();
                } catch (e) {
                  setError(extractErrorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
              Converter
            </button>
          </div>
        </DropZoneCard>
      )}

      {tab === "ocr" && (
        <div className="space-y-4">
          <div className="surface-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-[13px] font-semibold text-main">
                Extrair texto de print copiado (Win + Shift + S)
              </div>
              <div className="text-xs text-muted mt-0.5">Reconhecimento offline nativo do Windows</div>
            </div>
            <div className="flex items-center gap-2">
              <PandoraSelect
                value={ocrLang}
                onChange={(val) => setOcrLang(val)}
                options={ocrLangs.map((l) => ({
                  value: l,
                  label: l === "auto" ? "Automático" : l,
                }))}
                className="min-w-[160px]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    setOcrResult(await api.ocrClipboard(ocrLang));
                  } catch (e) {
                    setError(extractErrorMessage(e));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Clipboard className="w-4 h-4" />}
                Ler print copiado
              </button>
            </div>
          </div>

          <DropZoneCard
            title="Extrair texto de arquivo de imagem"
            files={ocrFiles}
            onChange={setOcrFiles}
            multiple={false}
            filters={[{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "bmp", "tiff"] }]}
            headerActions={
              <button
                type="button"
                disabled={busy || !ocrFiles[0]}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    setOcrResult(await api.ocrImage(ocrFiles[0].path, ocrLang));
                  } catch (e) {
                    setError(extractErrorMessage(e));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer"
              >
                <ScanText className="w-3.5 h-3.5" />
                Extrair texto
              </button>
            }
          >
            {ocrResult && (
              <div className="surface-card rounded-xl p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-main tabular-nums">
                    {ocrResult.language} • {ocrResult.line_count} linhas • {ocrResult.char_count} caracteres
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(ocrResult.text);
                      showToast("Texto copiado.");
                    }}
                    className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs cursor-pointer"
                  >
                    <CopyCheck className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                    Copiar
                  </button>
                </div>
                <textarea
                  readOnly
                  rows={8}
                  value={ocrResult.text}
                  className="field-input w-full p-3 font-mono selectable"
                />
              </div>
            )}
          </DropZoneCard>
        </div>
      )}

      {tab === "privacy" && (
        <DropZoneCard
          title="Remover metadados e dados ocultos"
          subtitle="Fotos (EXIF/GPS), PDF e Office (.docx, .xlsx, .pptx)"
          files={privFiles}
          onChange={setPrivFiles}
          multiple
          filters={[
            {
              name: "Arquivos",
              extensions: ["pdf", "jpg", "jpeg", "png", "webp", "bmp", "tiff", "docx", "xlsx", "pptx"],
            },
          ]}
          headerActions={
            <button
              type="button"
              disabled={busy || privFiles.length === 0}
              onClick={async () => {
                setBusy(true);
                setError(null);
                setJob(null);
                try {
                  const res = await api.privacyScrubMetadata(
                    privFiles.map((f) => f.path),
                    null
                  );
                  setJob(res);
                  pushJobToast(res);
                  onJobDone();
                } catch (e) {
                  setError(extractErrorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
              className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Shield className="w-3.5 h-3.5" />}
              Limpar {privFiles.length} arquivo(s)
            </button>
          }
        />
      )}

      {tab === "duplicates" && (
        <div className="space-y-4">
          <div className="surface-card rounded-xl p-4 flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              onClick={async () => {
                const d = await pickFiles({ directory: true, multiple: false, title: "Selecionar pasta" });
                if (d[0]) setDupDir(d[0]);
              }}
              className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs cursor-pointer"
            >
              <FolderSearch className="w-4 h-4 text-[var(--accent-icon)]" />
              Pasta
            </button>
            <input
              type="text"
              readOnly
              value={dupDir || "Selecione uma pasta"}
              className="field-input flex-1 px-3 py-2"
            />
            <div className="flex items-center gap-1.5 text-sub">
              <span>Mín. KB:</span>
              <input
                type="number"
                value={dupMinKb}
                onChange={(e) => setDupMinKb(parseInt(e.target.value, 10) || 1)}
                className="field-input w-18 px-2 py-1.5"
              />
            </div>
            <button
              type="button"
              disabled={busy || !dupDir}
              onClick={async () => {
                setBusy(true);
                setError(null);
                setDupScan(null);
                setSelectedDups(new Set());
                try {
                  const res = await api.scanDuplicates(dupDir, dupMinKb);
                  setDupScan(res);
                  const autoSel = new Set<string>();
                  res.duplicate_groups.forEach((g) => g.files.slice(1).forEach((f) => autoSel.add(f)));
                  setSelectedDups(autoSel);
                } catch (e) {
                  setError(extractErrorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSearch className="w-4 h-4" />}
              Buscar duplicados
            </button>
          </div>

          {dupScan && (
            <div className="surface-card rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                <div className="flex flex-wrap gap-3 text-sub">
                  <span>Verificados: <strong className="text-main">{dupScan.scanned_files}</strong></span>
                  <span>Grupos: <strong className="text-main">{dupScan.duplicate_groups.length}</strong></span>
                  <span>Recuperável: <strong className="text-main">{formatBytes(dupScan.total_wasted_bytes)}</strong></span>
                </div>
                {selectedDups.size > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const freed = await api.deleteDuplicateFiles(Array.from(selectedDups));
                      showToast(`${formatBytes(freed)} liberados.`);
                      setDupScan(null);
                      setSelectedDups(new Set());
                    }}
                    className="banner-danger inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Excluir {selectedDups.size} cópia(s)
                  </button>
                )}
              </div>

              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {dupScan.duplicate_groups.length === 0 ? (
                  <div className="text-center py-6 text-xs text-muted">
                    Nenhum arquivo duplicado encontrado.
                  </div>
                ) : (
                  dupScan.duplicate_groups.map((g) => (
                    <div key={g.hash} className="p-3 rounded-lg surface-subtle space-y-1.5 text-xs">
                      <div className="flex justify-between text-muted tabular-nums">
                        <span>{formatBytes(g.size_bytes)} • {g.files.length} cópias</span>
                        <span>Economia: {formatBytes(g.wasted_bytes)}</span>
                      </div>
                      {g.files.map((fp, i) => (
                        <label key={fp} className="flex items-center gap-2 text-main cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedDups.has(fp)}
                            onChange={(e) => {
                              const next = new Set(selectedDups);
                              if (e.target.checked) next.add(fp);
                              else next.delete(fp);
                              setSelectedDups(next);
                            }}
                            className="accent-red-600"
                          />
                          <span className="truncate font-mono text-[11px]">{fp}</span>
                          {i === 0 && (
                            <span className="banner-success px-1.5 py-0.5 rounded text-[10px] font-medium">
                              Original
                            </span>
                          )}
                        </label>
                      ))}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "rename" && (
        <DropZoneCard
          title="Renomear arquivos em lote"
          files={renFiles}
          onChange={setRenFiles}
          multiple
        >
          <div className="surface-card rounded-xl p-4 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <input
              placeholder="Prefixo"
              value={renOpts.prefix}
              onChange={(e) => setRenOpts({ ...renOpts, prefix: e.target.value })}
              className="field-input px-3 py-2"
            />
            <input
              placeholder="Sufixo"
              value={renOpts.suffix}
              onChange={(e) => setRenOpts({ ...renOpts, suffix: e.target.value })}
              className="field-input px-3 py-2"
            />
            <input
              placeholder="Localizar"
              value={renOpts.find_text}
              onChange={(e) => setRenOpts({ ...renOpts, find_text: e.target.value })}
              className="field-input px-3 py-2"
            />
            <input
              placeholder="Substituir por"
              value={renOpts.replace_text}
              onChange={(e) => setRenOpts({ ...renOpts, replace_text: e.target.value })}
              className="field-input px-3 py-2"
            />
            <PandoraSelect
              value={renOpts.case_mode}
              onChange={(val) =>
                setRenOpts({ ...renOpts, case_mode: val as BatchRenameOptions["case_mode"] })
              }
              options={[
                { value: "keep", label: "Manter formato" },
                { value: "lower", label: "minúsculas" },
                { value: "upper", label: "MAIÚSCULAS" },
                { value: "slug", label: "padrao-sem-acento" },
              ]}
              className="min-w-[180px]"
            />
            <label className="inline-flex items-center gap-2 text-sub cursor-pointer">
              <input
                type="checkbox"
                checked={renOpts.add_numbering}
                onChange={(e) => setRenOpts({ ...renOpts, add_numbering: e.target.checked })}
                className="accent-blue-600"
              />
              Numerar (_001)
            </label>
            <label className="inline-flex items-center gap-2 text-sub cursor-pointer">
              <input
                type="checkbox"
                checked={renOpts.use_regex}
                onChange={(e) => setRenOpts({ ...renOpts, use_regex: e.target.checked })}
                className="accent-blue-600"
              />
              Expressão regular
            </label>
            <button
              type="button"
              disabled={renPreview.filter((i) => i.changed && !i.conflict).length === 0}
              onClick={async () => {
                const count = await api.renameApply(renPreview);
                showToast(`${count} arquivo(s) renomeado(s).`);
                setRenFiles([]);
                setRenPreview([]);
              }}
              className="btn-primary py-2 rounded-lg text-xs cursor-pointer"
            >
              Renomear
            </button>
          </div>

          {renPreview.length > 0 && (
            <div className="surface-card rounded-xl p-4 max-h-56 overflow-y-auto space-y-1 text-xs font-mono">
              {renPreview.map((p) => (
                <div key={p.original_path} className="flex items-center justify-between gap-2 px-2.5 py-1 rounded surface-subtle">
                  <span className="text-muted truncate">{p.original_name}</span>
                  <span className="text-muted">→</span>
                  <span className={`truncate ${p.conflict ? "text-red-600 font-semibold" : p.changed ? "text-emerald-700 dark:text-emerald-400 font-medium" : "text-muted"}`}>
                    {p.new_name} {p.conflict ? "(Conflito)" : ""}
                  </span>
                </div>
              ))}
            </div>
          )}
        </DropZoneCard>
      )}

      {tab === "qr" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="surface-card rounded-xl p-4 space-y-3 text-xs">
            <div className="font-semibold text-main">Conteúdo do QR Code</div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setQrPayload("WIFI:T:WPA;S:NomeDaRede;P:Senha123;;")}
                className="btn-secondary px-2.5 py-1 rounded-md text-xs cursor-pointer"
              >
                Wi-Fi
              </button>
              <button
                type="button"
                onClick={() => setQrPayload("https://")}
                className="btn-secondary px-2.5 py-1 rounded-md text-xs cursor-pointer"
              >
                Link
              </button>
            </div>
            <textarea
              rows={5}
              value={qrPayload}
              onChange={(e) => setQrPayload(e.target.value)}
              placeholder="Digite o texto, link, Wi-Fi ou chave PIX"
              className="field-input w-full p-3 font-mono selectable"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={async () => setQrResult(await api.qrGenerate(qrPayload, null))}
                className="btn-primary flex-1 py-2 rounded-lg text-xs cursor-pointer"
              >
                Gerar prévia
              </button>
              <button
                type="button"
                onClick={async () => {
                  const out = await pickSaveFile({
                    title: "Salvar QR Code",
                    defaultPath: "qrcode.png",
                    filters: [{ name: "PNG", extensions: ["png"] }],
                  });
                  if (!out) return;
                  setQrResult(await api.qrGenerate(qrPayload, out));
                  showToast("QR Code salvo.");
                }}
                className="btn-secondary px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                Salvar PNG
              </button>
            </div>
          </div>

          <div className="surface-card rounded-xl p-4 flex flex-col items-center justify-center min-h-[250px]">
            {qrResult ? (
              <div
                className="p-3 bg-white rounded-xl border border-[var(--border-subtle)]"
                dangerouslySetInnerHTML={{ __html: qrResult.svg }}
              />
            ) : (
              <div className="text-xs text-muted flex flex-col items-center gap-2">
                <QrCode className="w-8 h-8 opacity-40" />
                Prévia do QR Code
              </div>
            )}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
