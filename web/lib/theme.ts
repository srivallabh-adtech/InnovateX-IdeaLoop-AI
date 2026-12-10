"use client";
import { useEffect, useState } from "react";
import { THEME_KEY, type ThemeMode } from "./theme-script";

export type { ThemeMode };

function savedMode(): ThemeMode {
  try {
    const m = localStorage.getItem(THEME_KEY);
    return m === "light" || m === "system" ? m : "dark";
  } catch { return "dark"; }
}

const resolve = (m: ThemeMode): "dark" | "light" =>
  m === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : m;

function apply(m: ThemeMode) {
  document.documentElement.dataset.theme = resolve(m);
  window.dispatchEvent(new Event("nexus-theme"));
}

export function setThemeMode(m: ThemeMode) {
  try { localStorage.setItem(THEME_KEY, m); } catch {}
  apply(m);
}

/** The saved choice (dark / light / system) and what is on screen now (dark / light). */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>("dark");
  const [resolved, setResolved] = useState<"dark" | "light">("dark");
  useEffect(() => {
    const sync = () => { setMode(savedMode()); setResolved(document.documentElement.dataset.theme === "light" ? "light" : "dark"); };
    const onSystem = () => { if (savedMode() === "system") apply("system"); };   // Windows switched light/dark
    const onStorage = (e: StorageEvent) => { if (e.key === THEME_KEY) apply(savedMode()); };   // another tab
    const mq = matchMedia("(prefers-color-scheme: light)");
    sync();
    mq.addEventListener("change", onSystem);
    window.addEventListener("nexus-theme", sync);
    window.addEventListener("storage", onStorage);
    return () => { mq.removeEventListener("change", onSystem); window.removeEventListener("nexus-theme", sync); window.removeEventListener("storage", onStorage); };
  }, []);
  return { mode, resolved, setMode: setThemeMode };
}

/** A CSS variable's current value, for code that cannot use var() (the galaxy graph draws on a canvas). */
export const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
