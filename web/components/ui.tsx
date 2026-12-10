"use client";
import clsx from "clsx";
import { Loader2, X } from "lucide-react";
import React from "react";

export function Panel({ title, right, children, className, corners, bodyClass }: {
  title?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; className?: string; corners?: boolean; bodyClass?: string;
}) {
  return (
    <section className={clsx("panel", corners && "panel-corners", className)}>
      {(title || right) && (
        <header className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2">
          <h3 className="hud-title">{title}</h3>
          <div className="flex items-center gap-2">{right}</div>
        </header>
      )}
      <div className={clsx("px-4 pb-4", !title && !right && "pt-4", bodyClass)}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, sub, tone = "hud", icon }: {
  label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "hud" | "ok" | "warn" | "bad" | "violet"; icon?: React.ReactNode;
}) {
  const c = { hud: "text-hud", ok: "text-ok", warn: "text-warn", bad: "text-bad", violet: "text-violet" }[tone];
  return (
    <div className="panel px-4 py-3.5 scan-line">
      <div className="flex items-center justify-between">
        <span className="hud-title !text-slate-400">{label}</span>
        <span className={clsx("opacity-80", c)}>{icon}</span>
      </div>
      <div className={clsx("num mt-1.5 text-[26px] font-semibold leading-none glow-text", c)}>{value}</div>
      {sub && <div className="mt-1.5 text-xs text-slate-400">{sub}</div>}
    </div>
  );
}

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" | "ok" | "subtle"; loading?: boolean; size?: "sm" | "md" };
export function Button({ variant = "primary", loading, size = "md", className, children, disabled, ...p }: BtnProps) {
  const v = {
    primary: "bg-hud/15 text-hud border-hud/40 hover:bg-hud/25 hover:shadow-[0_0_20px_-4px_rgba(34,211,238,.6)]",
    ok: "bg-ok/15 text-ok border-ok/40 hover:bg-ok/25",
    danger: "bg-bad/10 text-bad border-bad/40 hover:bg-bad/20",
    ghost: "bg-transparent text-slate-300 border-ink-600 hover:border-hud/50 hover:text-hud",
    subtle: "bg-ink-800 text-slate-200 border-ink-700 hover:border-ink-600",
  }[variant];
  return (
    <button {...p} disabled={disabled || loading}
      className={clsx("inline-flex items-center justify-center gap-2 rounded-lg border font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer",
        size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-2 text-sm", v, className)}>
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{children}
    </button>
  );
}

const STATUS_TONE: Record<string, string> = {
  Draft: "text-slate-300 border-slate-500/40 bg-slate-500/10",
  Submitted: "text-sky-300 border-sky-400/40 bg-sky-400/10",
  "Under Review": "text-hud border-hud/40 bg-hud/10",
  "Needs Revision": "text-warn border-warn/40 bg-warn/10",
  Parked: "text-slate-400 border-slate-500/40 bg-slate-500/10",
  Rejected: "text-bad border-bad/40 bg-bad/10",
  Approved: "text-ok border-ok/40 bg-ok/10",
  "In Progress": "text-violet border-violet/40 bg-violet/10",
  Implemented: "text-emerald-200 border-emerald-300/50 bg-emerald-400/15",
  New: "text-sky-300 border-sky-400/40 bg-sky-400/10",
  Active: "text-violet border-violet/40 bg-violet/10",
  Resolved: "text-ok border-ok/40 bg-ok/10",
  Closed: "text-slate-400 border-slate-500/40 bg-slate-500/10",
};
export function StatusPill({ status, className }: { status: string; className?: string }) {
  return <span className={clsx("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", STATUS_TONE[status] || STATUS_TONE.Draft, className)}>
    <span className="h-1.5 w-1.5 rounded-full bg-current" />{status}</span>;
}

export function Badge({ children, tone = "slate", className }: { children: React.ReactNode; tone?: "slate" | "hud" | "ok" | "warn" | "bad" | "violet"; className?: string }) {
  const t = { slate: "text-slate-300 bg-ink-700/80 border-ink-600", hud: "text-hud bg-hud/10 border-hud/30", ok: "text-ok bg-ok/10 border-ok/30",
    warn: "text-warn bg-warn/10 border-warn/30", bad: "text-bad bg-bad/10 border-bad/30", violet: "text-violet bg-violet/10 border-violet/30" }[tone];
  return <span className={clsx("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px]", t, className)}>{children}</span>;
}

// CSS variables, so the colours follow the light / dark theme
export const scoreTone = (s?: number | null) => (s == null ? "var(--color-slate-500)" : s >= 70 ? "var(--color-ok)" : s >= 50 ? "var(--color-hud)" : s >= 35 ? "var(--color-warn)" : "var(--color-bad)");

export function ScoreRing({ value, size = 64, stroke = 6, label }: { value: number | null | undefined; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, value ?? 0));
  const col = scoreTone(value);
  return (
    <div className="relative inline-grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--chart-grid)" strokeWidth={stroke} fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke={col} strokeWidth={stroke} fill="none" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c - (c * v) / 100} style={{ filter: `drop-shadow(0 0 6px ${col})`, transition: "stroke-dashoffset .8s" }} />
      </svg>
      <div className="absolute text-center leading-none">
        <div className="num font-semibold" style={{ color: col, fontSize: size * 0.28 }}>{value == null ? "--" : Math.round(value)}</div>
        {label && <div className="mt-0.5 text-[9px] uppercase tracking-wider text-slate-500">{label}</div>}
      </div>
    </div>
  );
}

export function Avatar({ name, size = 26 }: { name?: string; size?: number }) {
  const init = (name || "?").split(" ").filter(Boolean).slice(-2).map((x) => x[0]).join("").toUpperCase();
  const hue = [...(name || "?")].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 360;
  return <span title={name} className="inline-grid shrink-0 place-items-center rounded-full font-semibold text-[10px] text-[#fff] ring-1 ring-black/10"
    style={{ width: size, height: size, background: `linear-gradient(135deg,hsl(${hue} 70% 45%),hsl(${(hue + 40) % 360} 70% 35%))` }}>{init}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return <div className="flex items-center gap-2 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin text-hud" />{label}</div>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-dashed border-ink-600 px-4 py-8 text-center text-sm text-slate-500">{children}</div>;
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-black/70 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div className={clsx("panel panel-corners flex max-h-[90vh] w-full min-w-0 flex-col", wide ? "max-w-4xl" : "max-w-xl")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between border-b border-ink-700 px-5 py-3">
          <h2 className="hud-title !text-sm">{title}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 overflow-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return <label className="block"><span className="mb-1 block text-xs font-medium text-slate-400">{label}</span>{children}{hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}</label>;
}

/** A form field with a required mark, a live character count and an inline error under the input. */
export function CheckedField({ label, required, error, count, max, hint, children }: {
  label: string; required?: boolean; error?: string; count?: number; max?: number; hint?: React.ReactNode; children: React.ReactNode;
}) {
  const near = max != null && count != null && count > max * 0.9;
  return (
    <label className={clsx("block", error && "field-invalid")}>
      <span className="mb-1 block text-xs font-medium text-slate-400">{label}{required && <span className="ml-0.5 text-bad">*</span>}</span>
      {children}
      <span className="mt-1 flex min-h-[15px] justify-between gap-3 text-[11px] leading-[15px]">
        <span className={error ? "text-bad" : "text-slate-500"} role={error ? "alert" : undefined}>{error || hint}</span>
        {max != null && !!count && <span className={clsx("num shrink-0", near ? "text-warn" : "text-slate-500")}>{count} / {max}</span>}
      </span>
    </label>
  );
}

export function Progress({ value, className }: { value: number; className?: string }) {
  return <div className={clsx("h-1.5 w-full overflow-hidden rounded-full bg-ink-700", className)}>
    <div className="h-full rounded-full bg-gradient-to-r from-hud to-ok transition-all" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></div>;
}
