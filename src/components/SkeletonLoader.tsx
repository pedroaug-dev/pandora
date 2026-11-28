import React, { useEffect, useState } from "react";

export const SkeletonCardGrid: React.FC<{ count?: number; colsClass?: string }> = ({
  count = 4,
  colsClass = "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
}) => (
  <div className={`grid ${colsClass} gap-3.5`} aria-busy="true">
    {Array.from({ length: count }).map((_, i) => (
      <div
        key={i}
        className="surface-card rounded-2xl p-5 space-y-4 overflow-hidden"
      >
        <div className="flex items-start justify-between">
          <div className="w-11 h-11 rounded-xl skeleton-shimmer" />
          <div className="w-14 h-4 rounded-md skeleton-shimmer" />
        </div>
        <div className="space-y-2">
          <div className="h-3.5 w-2/3 rounded skeleton-shimmer" />
          <div className="h-3 w-full rounded skeleton-shimmer" />
          <div className="h-3 w-4/5 rounded skeleton-shimmer" />
        </div>
      </div>
    ))}
  </div>
);

export const SkeletonThumbGrid: React.FC<{ count?: number }> = ({ count = 8 }) => (
  <div
    className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3"
    aria-busy="true"
  >
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="rounded-xl p-2.5 surface-subtle space-y-2">
        <div className="w-full h-36 rounded-lg skeleton-shimmer" />
        <div className="h-3 w-1/2 mx-auto rounded skeleton-shimmer" />
        <div className="h-6 w-full rounded-md skeleton-shimmer" />
      </div>
    ))}
  </div>
);

export const BatchProgressBar: React.FC<{
  label: string;
  current: number;
  total: number;
  indeterminate?: boolean;
}> = ({ label, current, total, indeterminate = false }) => {
  const [simPct, setSimPct] = useState(6);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!indeterminate && total > 0) {
      setSimPct(0);
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    setSimPct(6);
    setElapsedSec(0);

    const timer = window.setInterval(() => {
      const sec = (Date.now() - started) / 1000;
      setElapsedSec(Math.floor(sec));
      // Smooth asymptotic progress curve approaching 95% while awaiting backend completion
      const estimated = Math.min(95, Math.max(6, Math.round(95 * (1 - Math.exp(-sec / 5.5)))));
      setSimPct((prev) => Math.max(prev, estimated));
    }, 180);

    return () => window.clearInterval(timer);
  }, [indeterminate, total, label]);

  const isExact = !indeterminate && total > 0;
  const pct = isExact ? Math.min(100, Math.round((current / total) * 100)) : simPct;

  return (
    <div className="surface-card rounded-xl p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="font-medium text-main truncate">{label}</span>
        <div className="flex items-center gap-2 tabular-nums shrink-0">
          {isExact ? (
            <span className="text-muted">
              {current}/{total}
            </span>
          ) : elapsedSec >= 2 ? (
            <span className="text-muted">{elapsedSec}s</span>
          ) : null}
          <span className="px-2 py-0.5 rounded-md pill-accent text-[11px] font-semibold">
            {pct}%
          </span>
        </div>
      </div>
      <div className="w-full h-2.5 rounded-full surface-subtle overflow-hidden">
        <div
          className="h-full rounded-full pandora-gradient transition-all duration-300 ease-out"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
};
