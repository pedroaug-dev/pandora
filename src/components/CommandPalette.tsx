import React, { useEffect, useMemo, useRef, useState } from "react";
import { Clock, CornerDownLeft, Search, X } from "lucide-react";
import {
  TOOL_BY_ID,
  TOOL_CATEGORY_META,
  TOOL_REGISTRY,
  type ToolDefinition,
} from "@/registry/toolRegistry";

interface CommandPaletteProps {
  open: boolean;
  recentIds: string[];
  onClose: () => void;
  onSelectTool: (tool: ToolDefinition) => void;
}

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  recentIds,
  onClose,
  onSelectTool,
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const results = useMemo(() => {
    const q = normalizeText(query.trim());
    if (!q) {
      const recents = recentIds
        .map((id) => TOOL_BY_ID.get(id))
        .filter((t): t is ToolDefinition => Boolean(t));
      const recentSet = new Set(recents.map((r) => r.id));
      const rest = TOOL_REGISTRY.filter((t) => !recentSet.has(t.id));
      return { recents, items: [...recents, ...rest] };
    }

    const scored = TOOL_REGISTRY.map((tool) => {
      const title = normalizeText(tool.title);
      const desc = normalizeText(tool.desc);
      const cat = normalizeText(TOOL_CATEGORY_META[tool.category].label);
      const kw = normalizeText(tool.keywords.join(" "));
      let score = 0;
      if (title.startsWith(q)) score += 100;
      else if (title.includes(q)) score += 70;
      if (kw.includes(q)) score += 50;
      if (cat.includes(q)) score += 30;
      if (desc.includes(q)) score += 20;
      return { tool, score };
    })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.tool);

    return { recents: [], items: scored };
  }, [query, recentIds]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => Math.min(i + 1, Math.max(0, results.items.length - 1)));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && results.items[activeIdx]) {
        e.preventDefault();
        onSelectTool(results.items[activeIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, results.items, activeIdx, onClose, onSelectTool]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector(`[data-idx="${activeIdx}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;
  const recentCount = results.recents.length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[11vh] px-4 bg-black/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Busca rápida de ferramentas"
        className="w-full max-w-xl surface-elevated rounded-2xl shadow-2xl border border-[var(--border-strong)] overflow-hidden toast-enter"
      >
        {/* Search Input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-subtle">
          <Search className="w-4 h-4 text-[var(--accent-icon)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar qualquer ferramenta (ex.: juntar, girar, comprimir, ocr, zip, whatsapp)..."
            className="flex-1 bg-transparent text-[13px] text-main placeholder:text-muted outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="p-1 rounded text-muted hover:text-main cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="px-1.5 py-0.5 rounded surface-subtle text-[10px] font-mono text-muted">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-[360px] overflow-y-auto p-2 space-y-1">
          {results.items.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted">
              Nenhuma ferramenta encontrada para &ldquo;{query}&rdquo;.
            </div>
          ) : (
            results.items.map((tool, idx) => {
              const cat = TOOL_CATEGORY_META[tool.category];
              const isSelected = idx === activeIdx;
              const showRecentHeader = !hasQuery && recentCount > 0 && idx === 0;
              const showAllHeader = !hasQuery && recentCount > 0 && idx === recentCount;

              return (
                <React.Fragment key={tool.id}>
                  {showRecentHeader && (
                    <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
                      <Clock className="w-3 h-3" />
                      Recentes
                    </div>
                  )}
                  {showAllHeader && (
                    <div className="px-2.5 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted border-t border-subtle mt-1">
                      Todas as ferramentas ({TOOL_REGISTRY.length})
                    </div>
                  )}
                  <button
                    type="button"
                    data-idx={idx}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => onSelectTool(tool)}
                    className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl text-left transition cursor-pointer ${
                      isSelected
                        ? "bg-[var(--accent-soft)] border border-[var(--accent-border)]"
                        : "border border-transparent hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 [&>svg]:w-4 [&>svg]:h-4 ${cat.tileClass}`}
                      >
                        {tool.icon}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-main truncate">
                          {tool.title}
                        </div>
                        <div className="text-[11px] text-sub truncate">{tool.desc}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[10px] font-medium text-muted px-2 py-0.5 rounded-md surface-subtle">
                        {cat.shortLabel}
                      </span>
                      {isSelected && (
                        <CornerDownLeft className="w-3.5 h-3.5 text-[var(--accent-icon)]" />
                      )}
                    </div>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div className="px-4 py-2 border-t border-subtle surface-subtle flex items-center justify-between text-[11px] text-muted">
          <span>{results.items.length} ferramenta(s) disponíveis offline</span>
          <div className="flex items-center gap-3">
            <span>↑↓ navegar</span>
            <span>Enter abrir</span>
          </div>
        </div>
      </div>
    </div>
  );
};
