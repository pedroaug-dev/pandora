import React, { createContext, useCallback, useContext, useState } from "react";
import type { JobTelemetry } from "@/types/pandora";

export interface ToastItem {
  id: string;
  kind: "success" | "error" | "info";
  title: string;
  subtitle?: string;
  outputPath?: string;
  savedPercent?: number;
  durationMs?: number;
}

interface ToastContextValue {
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, "id">) => void;
  pushJobToast: (job: JobTelemetry) => void;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, "id">) => {
      const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      const ttl = toast.kind === "error" ? 7000 : 5500;
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    },
    []
  );

  const pushJobToast = useCallback(
    (job: JobTelemetry) => {
      pushToast({
        kind: "success",
        title: job.title,
        subtitle: job.output_files[0]?.split("\\").pop(),
        outputPath: job.output_files[0],
        savedPercent: job.saved_bytes > 0 ? job.saved_percent : undefined,
        durationMs: job.duration_ms,
      });
    },
    [pushToast]
  );

  return (
    <ToastContext.Provider value={{ toasts, pushToast, pushJobToast, dismissToast }}>
      {children}
    </ToastContext.Provider>
  );
};

export function useToasts(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      toasts: [],
      pushToast: () => {},
      pushJobToast: () => {},
      dismissToast: () => {},
    };
  }
  return ctx;
}
