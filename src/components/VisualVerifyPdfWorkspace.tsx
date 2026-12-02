import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileCheck2,
  Fingerprint,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
} from "lucide-react";
import type { FileEntryInfo, PdfVerifySignaturesResult } from "@/types/pandora";
import { api, extractErrorMessage, formatBytes } from "@/services/tauriApi";
import { DropZoneCard } from "@/components/DropZoneCard";
import { AdobePdfScrollViewer } from "@/components/AdobePdfScrollViewer";

interface VisualVerifyPdfWorkspaceProps {
  files: FileEntryInfo[];
  onChangeFiles: (files: FileEntryInfo[]) => void;
}

export const VisualVerifyPdfWorkspace: React.FC<VisualVerifyPdfWorkspaceProps> = ({
  files,
  onChangeFiles,
}) => {
  const activeFile = files[0] ?? null;
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<PdfVerifySignaturesResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);
  const [showPreview, setShowPreview] = useState(false);

  const runVerification = async (path: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.pdfVerifySignatures(path);
      setResult(res);
    } catch (e) {
      setResult(null);
      setError(extractErrorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!activeFile?.path) {
      setResult(null);
      setError(null);
      setShowPreview(false);
      return;
    }
    runVerification(activeFile.path);
  }, [activeFile?.path]);

  const copySha256 = async () => {
    if (!result?.sha256_file) return;
    try {
      await navigator.clipboard.writeText(result.sha256_file);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // Ignore clipboard failure gracefully
    }
  };

  const overallStyle = !result
    ? null
    : result.overall_status === "valid"
    ? {
        border: "border-emerald-500/45 bg-emerald-500/6",
        icon: <ShieldCheck className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />,
        badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
        label: "Assinatura válida e confiável",
      }
    : result.overall_status === "valid_untrusted_ca"
    ? {
        border: "border-blue-500/45 bg-blue-500/6",
        icon: <FileCheck2 className="w-6 h-6 text-blue-600 dark:text-sky-400 shrink-0" />,
        badge: "bg-blue-500/15 text-blue-700 dark:text-sky-300",
        label: "Integridade criptográfica válida",
      }
    : result.overall_status === "tampered"
    ? {
        border: "border-red-500/55 bg-red-500/8",
        icon: <ShieldAlert className="w-6 h-6 text-red-600 dark:text-red-400 shrink-0" />,
        badge: "bg-red-500/15 text-red-700 dark:text-red-300",
        label: "Documento adulterado / inválido",
      }
    : {
        border: "border-amber-500/40 bg-amber-500/5",
        icon: <ShieldQuestion className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0" />,
        badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
        label: "Sem assinatura digital",
      };

  return (
    <div className="space-y-4">
      <DropZoneCard
        title="Selecionar PDF para validar assinaturas digitais"
        subtitle="Audita assinaturas visíveis e invisíveis diretamente nos metadados PKCS#7 / PAdES e verifica a integridade criptográfica dos bytes"
        files={files}
        onChange={onChangeFiles}
        multiple={false}
        showPreview={false}
        filters={[{ name: "PDF", extensions: ["pdf"] }]}
      />

      {error && (
        <div className="surface-card rounded-2xl p-4 border border-red-500/40 bg-red-500/5 flex items-start gap-3 text-xs text-red-700 dark:text-red-300">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {loading && activeFile && (
        <div className="surface-card rounded-2xl p-6 flex items-center justify-center gap-3 text-xs text-sub">
          <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-icon)]" />
          Auditando integridade criptográfica (SHA-256 / PKCS#7 / ByteRange / Cadeia X.509)...
        </div>
      )}

      {!loading && result && overallStyle && (
        <div className="space-y-4">
          {/* Overall Cryptographic Verdict Card */}
          <div className={`surface-card rounded-2xl p-5 border ${overallStyle.border} space-y-4`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {overallStyle.icon}
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-main">{overallStyle.label}</h3>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${overallStyle.badge}`}>
                      {result.total_signatures === 0
                        ? "0 assinaturas"
                        : `${result.valid_crypto_count}/${result.total_signatures} íntegra(s)`}
                    </span>
                    {result.invisible_count > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
                        <EyeOff className="w-3 h-3" />
                        {result.invisible_count} invisível(is)
                      </span>
                    )}
                    {result.is_locked && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                        <Lock className="w-3 h-3" />
                        Documento bloqueado
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-sub leading-relaxed">{result.overall_summary}</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowPreview((v) => !v)}
                  className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
                >
                  {showPreview ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  {showPreview ? "Ocultar PDF" : "Visualizar PDF"}
                </button>
                <button
                  type="button"
                  onClick={() => activeFile && runVerification(activeFile.path)}
                  className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Revalidar
                </button>
              </div>
            </div>

            {/* Technical File Fingerprint & Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-3 border-t border-subtle text-[11px]">
              <div className="surface-subtle rounded-xl p-2.5">
                <div className="text-[10px] text-muted">Total de assinaturas</div>
                <div className="font-semibold text-main tabular-nums mt-0.5">
                  {result.total_signatures}{" "}
                  <span className="font-normal text-muted">
                    ({result.visible_count} visível • {result.invisible_count} invisível)
                  </span>
                </div>
              </div>
              <div className="surface-subtle rounded-xl p-2.5">
                <div className="text-[10px] text-muted">Integridade dos bytes</div>
                <div
                  className={`font-semibold mt-0.5 ${
                    result.tampered_count > 0
                      ? "text-red-600 dark:text-red-400"
                      : result.total_signatures > 0
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-sub"
                  }`}
                >
                  {result.total_signatures === 0
                    ? "Não assinado"
                    : result.tampered_count > 0
                    ? "Adulterado / Quebrado"
                    : "100% Intacto"}
                </div>
              </div>
              <div className="surface-subtle rounded-xl p-2.5">
                <div className="text-[10px] text-muted">Bloqueio ISO 32000-1</div>
                <div className="font-semibold text-main mt-0.5 truncate" title={result.lock_policy ?? "Sem bloqueio"}>
                  {result.is_locked ? "Ativo (Somente leitura)" : "Permite co-assinatura"}
                </div>
              </div>
              <div className="surface-subtle rounded-xl p-2.5">
                <div className="text-[10px] text-muted">Tamanho do PDF</div>
                <div className="font-semibold text-main tabular-nums mt-0.5">
                  {formatBytes(result.file_size)}
                </div>
              </div>
            </div>

            {/* SHA-256 Document Hash Strip */}
            <div className="surface-subtle rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <Fingerprint className="w-3.5 h-3.5 text-[var(--accent-icon)] shrink-0" />
                <span className="text-muted shrink-0">SHA-256 do arquivo:</span>
                <code className="font-mono text-[10px] text-main truncate select-all">
                  {result.sha256_file}
                </code>
              </div>
              <button
                type="button"
                onClick={copySha256}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline cursor-pointer shrink-0"
              >
                {copiedHash ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedHash ? "Copiado" : "Copiar hash"}
              </button>
            </div>
          </div>

          {/* Individual Signature Audit Cards (Visible & Invisible) */}
          {result.signatures.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-semibold text-main px-1">
                Detalhes criptográficos de cada assinatura ({result.signatures.length})
              </div>

              {result.signatures.map((sig) => {
                const isTampered = sig.status === "tampered" || sig.status === "invalid";
                const isTrusted = sig.status === "valid";
                return (
                  <div
                    key={`${sig.index}_${sig.field_name}`}
                    className={`surface-card rounded-2xl p-4 border space-y-3 ${
                      isTampered
                        ? "border-red-500/45"
                        : isTrusted
                        ? "border-emerald-500/35"
                        : "border-blue-500/30"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                            isTampered
                              ? "bg-red-500/15 text-red-600 dark:text-red-400"
                              : isTrusted
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                              : "bg-blue-500/15 text-blue-600 dark:text-sky-400"
                          }`}
                        >
                          {isTampered ? (
                            <ShieldAlert className="w-4 h-4" />
                          ) : (
                            <Award className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-main">
                              #{sig.index} • {sig.signer_name}
                            </span>
                            {sig.is_invisible ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
                                <EyeOff className="w-3 h-3" />
                                Assinatura invisível (sem selo visual)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full surface-subtle text-sub text-[10px] font-medium">
                                <Eye className="w-3 h-3 text-[var(--accent-icon)]" />
                                Selo visual{sig.page_number ? ` • Pág. ${sig.page_number}` : ""}
                              </span>
                            )}
                            {sig.is_pades_scv2 && (
                              <span className="px-2 py-0.5 rounded-full pill-accent text-[10px] font-semibold">
                                PAdES-B-B
                              </span>
                            )}
                            {sig.locks_document && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                                <Lock className="w-2.5 h-2.5" />
                                {sig.doc_mdp_level === 1 ? "DocMDP P=1" : "FieldMDP All"}
                              </span>
                            )}
                          </div>
                          <p
                            className={`text-[11px] mt-1 ${
                              isTampered
                                ? "text-red-600 dark:text-red-400 font-medium"
                                : "text-sub"
                            }`}
                          >
                            {sig.status_summary}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-semibold shrink-0 ${
                          isTampered
                            ? "bg-red-500/15 text-red-700 dark:text-red-300"
                            : sig.crypto_valid
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {isTampered ? (
                          <AlertTriangle className="w-3 h-3" />
                        ) : (
                          <CheckCircle2 className="w-3 h-3" />
                        )}
                        {isTampered ? "Inválida / Adulterada" : "Hash CMS Válido"}
                      </span>
                    </div>

                    {/* Metadata Grid */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1.5 pt-2.5 border-t border-subtle text-[11px]">
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Emissor (AC):</span>
                        <span className="text-main font-medium text-right truncate">
                          {sig.issuer_cn || "—"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Data da assinatura:</span>
                        <span className="text-main font-medium tabular-nums text-right">
                          {sig.signed_at || "Não informada"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Validade do certificado:</span>
                        <span className="text-main tabular-nums text-right">
                          {sig.valid_from && sig.valid_to
                            ? `${sig.valid_from} até ${sig.valid_to}`
                            : "—"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Algoritmo / SubFilter:</span>
                        <span className="text-main font-mono text-[10px] text-right">
                          {sig.digest_algorithm} • {sig.sub_filter}
                        </span>
                      </div>
                      {sig.reason && (
                        <div className="flex justify-between gap-2">
                          <span className="text-muted">Motivo:</span>
                          <span className="text-main text-right truncate">{sig.reason}</span>
                        </div>
                      )}
                      {sig.location && (
                        <div className="flex justify-between gap-2">
                          <span className="text-muted">Localização:</span>
                          <span className="text-main text-right truncate">{sig.location}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Cadeia de confiança:</span>
                        <span className="text-sub text-right">
                          {sig.cert_chain_status} ({sig.chain_count} cert.)
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Cobertura ByteRange:</span>
                        <span className="text-sub tabular-nums text-right">
                          {sig.covers_whole_document
                            ? "100% do documento"
                            : `Revisão até ${(sig.byte_range[2] + sig.byte_range[3]).toLocaleString("pt-BR")} B`}
                        </span>
                      </div>
                      {sig.subject_dn && (
                        <div className="md:col-span-2 pt-1 text-[10px] text-muted break-all">
                          <strong className="text-sub">DN:</strong> {sig.subject_dn}
                          {sig.serial_number ? ` • Serial: ${sig.serial_number}` : ""}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Optional Document Viewer */}
          {showPreview && activeFile && (
            <AdobePdfScrollViewer
              pdfPath={activeFile.path}
              title={activeFile.name}
              badge="Visualização do documento auditado"
            />
          )}
        </div>
      )}
    </div>
  );
};
