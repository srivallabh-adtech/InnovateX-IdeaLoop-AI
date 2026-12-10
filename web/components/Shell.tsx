"use client";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Activity, Boxes, Cpu, FlaskConical, Gauge, GitFork, Kanban, KeyRound, Lightbulb, LogOut, Orbit, Rocket, ShieldCheck, SlidersHorizontal, UsersRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React from "react";
import { useApp } from "@/app/providers";
import { api } from "@/lib/api";
import ThemeToggle from "./ThemeToggle";
import { Avatar } from "./ui";

const NAV = [
  { href: "/", label: "Command Center", icon: Gauge, roles: ["admin", "reviewer", "employee"] },
  { href: "/ideas", label: "Idea Explorer", icon: Lightbulb, roles: ["admin", "reviewer", "employee"] },
  { href: "/review", label: "Review Queue", icon: ShieldCheck, roles: ["admin", "reviewer"] },
  { href: "/galaxy", label: "Galaxy + Fusion", icon: Orbit, roles: ["admin", "reviewer", "employee"] },
  { href: "/simulation", label: "Digital Twin", icon: FlaskConical, roles: ["admin", "reviewer", "employee"] },
  { href: "/board", label: "Boards", icon: Kanban, roles: ["admin", "reviewer", "employee"] },
  { href: "/execution", label: "Execution + Impact", icon: Rocket, roles: ["admin", "reviewer", "employee"] },
  { href: "/admin/users", label: "Users & Access", icon: UsersRound, roles: ["admin"] },
  { href: "/settings", label: "AI Settings", icon: SlidersHorizontal, roles: ["admin"] },
];

export default function Shell({ children }: { children: React.ReactNode }) {
  const { user, setUser, live } = useApp();
  const path = usePathname();
  const router = useRouter();
  const { data: ai } = useQuery({ queryKey: ["ai-status"], queryFn: () => api("/ai/status"), refetchInterval: 30000, enabled: !!user });
  if (path.startsWith("/login") || path.startsWith("/change-password"))
    return <>{children}<ThemeToggle className="fixed top-4 right-4 rounded-lg border border-ink-700 bg-ink-900/70 p-2" /></>;
  if (!user) return null;
  return (
    <div className="hud-bg flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-hud/10 bg-ink-950/70 backdrop-blur">
        <div className="flex items-center gap-3 px-5 pt-5 pb-6">
          <div className="relative grid h-9 w-9 place-items-center">
            <svg viewBox="0 0 40 40" className="absolute inset-0 spin-slow"><circle cx="20" cy="20" r="18" fill="none" stroke="var(--color-hud)" strokeOpacity=".5" strokeDasharray="6 5" /></svg>
            <Boxes className="h-4.5 w-4.5 text-hud" />
          </div>
          <div>
            <div className="text-[15px] font-bold tracking-[0.2em] text-white glow-text">NEXUS</div>
            <div className="text-[10px] tracking-widest text-slate-500">IDEALOOP AI</div>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">
          {NAV.filter((n) => n.roles.includes(user.role)).map((n) => {
            const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} className={clsx("group flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-all",
                active ? "bg-hud/10 text-hud shadow-[inset_2px_0_0_var(--color-hud)]" : "text-slate-400 hover:bg-ink-800 hover:text-slate-100")}>
                <n.icon className="h-4 w-4" />{n.label}
              </Link>
            );
          })}
        </nav>
        <div className="mx-3 mb-3 space-y-2 rounded-xl border border-ink-700 bg-ink-900/70 p-3 text-[11px]">
          <div className="flex items-center justify-between"><span className="text-slate-500">Realtime link</span>
            <span className={clsx("flex items-center gap-1.5", live.connected ? "text-ok" : "text-bad")}><span className="pulse-dot h-1.5 w-1.5 rounded-full bg-current" />{live.connected ? `${live.online} online` : "offline"}</span></div>
          <div className="flex items-center justify-between"><span className="flex items-center gap-1 text-slate-500"><Cpu className="h-3 w-3" />AI engine</span>
            <span className="max-w-28 truncate text-right text-slate-300" title={ai?.mode}>{ai?.generation_model || <span className="text-bad">offline</span>}</span></div>
          <div className="flex items-center justify-between"><span className="flex items-center gap-1 text-slate-500"><GitFork className="h-3 w-3" />Embeddings</span>
            <span className="max-w-28 truncate text-slate-300">{ai?.embedding_model || <span className="text-bad">offline</span>}</span></div>
        </div>
        <div className="flex items-center gap-2.5 border-t border-ink-700 px-4 py-3">
          <Avatar name={user.name} size={30} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm text-white">{user.name}</div>
            <div className="text-[10px] uppercase tracking-wider text-hud/80">{user.role}</div>
          </div>
          <ThemeToggle />
          <Link href="/change-password" title="Change password" className="text-slate-500 hover:text-hud"><KeyRound className="h-4 w-4" /></Link>
          <button title="Sign out" onClick={() => { setUser(null); router.push("/login"); }} className="text-slate-500 hover:text-hud cursor-pointer"><LogOut className="h-4 w-4" /></button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-7 py-6">{children}</main>
    </div>
  );
}

export function PageHeader({ title, sub, right }: { title: string; sub?: string; right?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="hud-title flex items-center gap-2"><Activity className="h-3 w-3" />Nexus / {title}</div>
        <h1 className="mt-1 text-2xl font-semibold text-white">{title}</h1>
        {sub && <p className="mt-0.5 text-sm text-slate-400">{sub}</p>}
      </div>
      <div className="flex items-center gap-2">{right}</div>
    </div>
  );
}
