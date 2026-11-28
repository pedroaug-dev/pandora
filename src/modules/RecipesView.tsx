import React, { useEffect, useState } from "react";
import { ArrowRight, Loader2, Play, Wand2 } from "lucide-react";
import type { FileEntryInfo, JobTelemetry, Recipe } from "@/types/pandora";
import { api, extractErrorMessage, pickFiles } from "@/services/tauriApi";
import { useToasts } from "@/context/ToastContext";
import { DropZoneCard } from "@/components/DropZoneCard";
import { JobResultBanner } from "@/components/JobResultBanner";
import { BatchProgressBar } from "@/components/SkeletonLoader";

interface RecipesViewProps {
  onJobDone: () => void;
}

export const RecipesView: React.FC<RecipesViewProps> = ({ onJobDone }) => {
  const { pushJobToast } = useToasts();
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [files, setFiles] = useState<FileEntryInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getRecipes().then((list) => {
      setRecipes(list);
      if (list[0]) setSelectedId(list[0].id);
    });
  }, []);

  const activeRecipe = recipes.find((r) => r.id === selectedId) ?? null;

  const handleRunRecipe = async () => {
    if (!activeRecipe || files.length === 0) return;
    const dirs = await pickFiles({
      directory: true,
      multiple: false,
      title: "Pasta de saída",
    });
    if (!dirs[0]) return;

    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const res = await api.runRecipe(
        activeRecipe,
        files.map((f) => f.path),
        dirs[0]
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
        <Wand2 className="w-5 h-5 text-[var(--accent-icon)]" />
        <h1 className="text-lg font-semibold text-main">Automações</h1>
      </div>

      {busy && (
        <BatchProgressBar
          label={`Executando ${activeRecipe?.name ?? "automação"}...`}
          current={1}
          total={1}
          indeterminate
        />
      )}

      <JobResultBanner job={job} error={error} onDismiss={() => { setJob(null); setError(null); }} />

      {!job && (
        <>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {recipes.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => {
              setSelectedId(r.id);
              setFiles([]);
            }}
            className={`text-left rounded-xl p-4 cursor-pointer ${
              selectedId === r.id ? "option-card-active" : "surface-card hover:border-[var(--border-strong)]"
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[13px] font-semibold text-main">{r.name}</span>
              <span className="px-2 py-0.5 rounded text-[10px] font-semibold pill-accent">
                {r.badge}
              </span>
            </div>
            <p className="text-xs text-sub">{r.description}</p>
            <div className="flex flex-wrap items-center gap-1.5 mt-3">
              {r.steps.map((s, idx) => (
                <React.Fragment key={idx}>
                  <span className="px-2 py-0.5 rounded surface-subtle text-[11px] text-sub">
                    {idx + 1}. {s.label}
                  </span>
                  {idx < r.steps.length - 1 && (
                    <ArrowRight className="w-3 h-3 text-[var(--accent-icon)]" />
                  )}
                </React.Fragment>
              ))}
            </div>
          </button>
        ))}
      </div>

      {activeRecipe && (
        <DropZoneCard
          title={activeRecipe.name}
          subtitle={`Formatos: ${activeRecipe.accepted_extensions.map((e) => "." + e).join(", ")}`}
          files={files}
          onChange={setFiles}
          multiple
          reorderable
          filters={[{ name: activeRecipe.name, extensions: activeRecipe.accepted_extensions }]}
          headerActions={
            <button
              type="button"
              disabled={busy || files.length === 0}
              onClick={handleRunRecipe}
              className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Executar automação
            </button>
          }
        />
      )}
        </>
      )}
    </div>
  );
};
