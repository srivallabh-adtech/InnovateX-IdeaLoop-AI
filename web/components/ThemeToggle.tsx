"use client";
import clsx from "clsx";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme, type ThemeMode } from "@/lib/theme";

const NEXT: Record<ThemeMode, ThemeMode> = { dark: "light", light: "system", system: "dark" };
const LABEL: Record<ThemeMode, string> = { dark: "Dark", light: "Light", system: "Same as Windows" };
const ICON = { dark: Moon, light: Sun, system: Monitor };

/** One button: Dark → Light → Same as Windows. */
export default function ThemeToggle({ className }: { className?: string }) {
  const { mode, setMode } = useTheme();
  const Icon = ICON[mode];
  return (
    <button type="button" onClick={() => setMode(NEXT[mode])} className={clsx("cursor-pointer text-slate-500 hover:text-hud", className)}
      title={`Theme: ${LABEL[mode]}. Click for ${LABEL[NEXT[mode]]}`} aria-label={`Theme: ${LABEL[mode]}`}>
      <Icon className="h-4 w-4" />
    </button>
  );
}
