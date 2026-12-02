import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface PandoraSelectOption {
  value: string;
  label: string;
  group?: string;
  style?: React.CSSProperties;
}

interface PandoraSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: PandoraSelectOption[];
  placeholder?: string;
  className?: string;
  triggerStyle?: React.CSSProperties;
  disabled?: boolean;
  size?: "sm" | "md";
  ariaLabel?: string;
}

export const PandoraSelect: React.FC<PandoraSelectProps> = ({
  value,
  onChange,
  options,
  placeholder = "Selecionar...",
  className = "",
  triggerStyle,
  disabled = false,
  size = "md",
  ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const [menuPos, setMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value]
  );

  const groupedSections = useMemo(() => {
    const sections: Array<{ group: string | null; items: Array<{ opt: PandoraSelectOption; flatIdx: number }> }> = [];
    options.forEach((opt, flatIdx) => {
      const grp = opt.group ?? null;
      const last = sections[sections.length - 1];
      if (!last || last.group !== grp) {
        sections.push({ group: grp, items: [{ opt, flatIdx }] });
      } else {
        last.items.push({ opt, flatIdx });
      }
    });
    return sections;
  }, [options]);

  const computePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const gap = 6;
    const margin = 12;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const desiredMax = 280;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove - gap : spaceBelow - gap;
    const maxHeight = Math.max(120, Math.min(desiredMax, available));
    const width = Math.max(rect.width, 150);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    const top = openUp ? rect.top - gap : rect.bottom + gap;
    setMenuPos({ top, left, width, maxHeight, openUp });
  };

  useEffect(() => {
    if (!open) return;
    computePosition();
    const activeIndex = options.findIndex((o) => o.value === value);
    setHighlightIdx(activeIndex >= 0 ? activeIndex : 0);

    const handlePointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        setHighlightIdx((idx) => (idx + 1) % Math.max(1, options.length));
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setHighlightIdx((idx) => (idx - 1 + options.length) % Math.max(1, options.length));
      } else if (ev.key === "Home") {
        ev.preventDefault();
        setHighlightIdx(0);
      } else if (ev.key === "End") {
        ev.preventDefault();
        setHighlightIdx(Math.max(0, options.length - 1));
      } else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        setHighlightIdx((curr) => {
          const picked = options[curr];
          if (picked) {
            onChange(picked.value);
            setOpen(false);
            triggerRef.current?.focus();
          }
          return curr;
        });
      }
    };

    const handleReposition = () => computePosition();

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [open, options, value, onChange]);

  const paddingClass = size === "sm" ? "px-2.5 py-1.5 text-[11px]" : "px-3 py-2 text-xs";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        style={triggerStyle ?? selectedOption?.style}
        className={`field-input inline-flex items-center justify-between gap-2 text-left cursor-pointer select-none transition disabled:opacity-45 disabled:cursor-not-allowed ${paddingClass} ${
          open ? "border-[var(--accent-icon)] ring-2 ring-blue-500/20" : ""
        } ${className}`}
      >
        <span className="truncate font-medium text-main">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-muted shrink-0 transition-transform duration-150 ${
            open ? "rotate-180 text-[var(--accent-icon)]" : ""
          }`}
        />
      </button>

      {open &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: "fixed",
              left: `${menuPos.left}px`,
              width: `${menuPos.width}px`,
              maxHeight: `${menuPos.maxHeight}px`,
              ...(menuPos.openUp
                ? { bottom: `${window.innerHeight - menuPos.top}px` }
                : { top: `${menuPos.top}px` }),
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-strong)",
            }}
            className="z-[9999] rounded-xl border p-1.5 overflow-y-auto shadow-[0_14px_34px_-6px_rgba(11,19,43,0.18),0_4px_12px_rgba(11,19,43,0.08)] dark:shadow-[0_18px_40px_-6px_rgba(0,0,0,0.65),0_4px_14px_rgba(0,0,0,0.4)]"
          >
            {groupedSections.map((section, sIdx) => (
              <div key={section.group ?? `sec_${sIdx}`} className={sIdx > 0 ? "mt-1 pt-1 border-t border-subtle" : ""}>
                {section.group && (
                  <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted select-none">
                    {section.group}
                  </div>
                )}
                {section.items.map(({ opt, flatIdx }) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = flatIdx === highlightIdx;
                  return (
                    <button
                      key={`${opt.value}_${flatIdx}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setHighlightIdx(flatIdx)}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      style={opt.style}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors ${
                        isSelected
                          ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold"
                          : isHighlighted
                          ? "bg-[var(--bg-hover)] text-main"
                          : "text-main hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && (
                        <Check className="w-3.5 h-3.5 text-[var(--accent-icon)] shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  );
};
