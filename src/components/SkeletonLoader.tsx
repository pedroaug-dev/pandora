import React from "react";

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
  const pct =
    indeterminate || total <= 0 ? 100 : Math.min(100, Math.round((current / total) * 100));
  return (
    <div className="surface-card rounded-xl p-4 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-main truncate">{label}</span>
        {!indeterminate && total > 0 && (
          <span className="text-muted tabular-nums shrink-0">
            {current}/{total} ({pct}%)
          </span>
        )}
      </div>
      <div className="w-full h-2 rounded-full surface-subtle overflow-hidden">
        <div
          className={`h-full rounded-full sunfox-gradient transition-all duration-300 ${
            indeterminate ? "progress-indeterminate w-2/5" : ""
          }`}
          style={indeterminate ? undefined : { width: `${pct}%` }}
        />
      </div>
    </div>
  );
};
