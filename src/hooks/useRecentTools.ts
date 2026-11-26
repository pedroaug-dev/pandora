import { useCallback, useState } from "react";

const STORAGE_KEY = "pandora_recent_tools_v1";
const MAX_RECENTS = 6;

function readInitial(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function useRecentTools() {
  const [recentIds, setRecentIds] = useState<string[]>(readInitial);

  const recordToolUse = useCallback((toolId: string) => {
    if (!toolId || toolId === "hub") return;
    setRecentIds((prev) => {
      const next = [toolId, ...prev.filter((id) => id !== toolId)].slice(0, MAX_RECENTS);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota issues
      }
      return next;
    });
  }, []);

  return { recentIds, recordToolUse };
}
