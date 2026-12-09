"use client";
import { useQuery } from "@tanstack/react-query";
import { Boxes, ShieldCheck, User as UserIcon, Crown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useApp } from "@/app/providers";
import { api, session, User } from "@/lib/api";
import { Avatar, Spinner } from "@/components/ui";

const ROLE_META = {
  admin: { icon: Crown, label: "Admin", desc: "Final approval, boards, company-wide impact" },
  reviewer: { icon: ShieldCheck, label: "Reviewer", desc: "Review queue, comments, recommendations" },
  employee: { icon: UserIcon, label: "Employee", desc: "Submit, refine and implement ideas" },
} as const;

export default function Login() {
  const { setUser } = useApp();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  useEffect(() => { setExpired(new URLSearchParams(location.search).has("expired")); }, []);
  const { data: users, error } = useQuery<User[]>({ queryKey: ["users"], queryFn: () => api("/users") });

  const signIn = async (u: User) => {
    setBusy(u.email);
    const r = await api("/auth/login", { body: { email: u.email } });
    session.set(r.token, r.user, r.expires_at);
    setUser(r.user);
    router.replace("/");
  };

  return (
    <div className="hud-bg grid min-h-screen place-items-center p-6">
      <div className="w-full max-w-4xl">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-2xl border border-hud/40 bg-hud/10 shadow-[0_0_60px_-10px_#22d3ee]">
            <Boxes className="h-8 w-8 text-hud" />
          </div>
          <h1 className="text-3xl font-bold tracking-[0.3em] text-white glow-text">NEXUS</h1>
          <p className="mt-2 text-sm text-slate-400">IdeaLoop AI · from raw idea to measured business impact</p>
          <p className="mt-1 text-xs text-slate-500">Demo personas (fictional). Pick a role to enter the command center.</p>
          {expired && <p className="mx-auto mt-3 w-fit rounded-lg border border-warn/40 bg-warn/10 px-3 py-1.5 text-xs text-warn">Your session expired. Please sign in again.</p>}
        </div>
        {error && <div className="panel p-4 text-center text-sm text-bad">API not reachable. Start the server on port 8000.</div>}
        {!users && !error && <div className="grid place-items-center"><Spinner label="Connecting to Nexus core..." /></div>}
        <div className="grid gap-4 md:grid-cols-3">
          {(["admin", "reviewer", "employee"] as const).map((role) => {
            const M = ROLE_META[role];
            return (
              <div key={role} className="panel panel-corners p-4">
                <div className="mb-3 flex items-center gap-2"><M.icon className="h-4 w-4 text-hud" /><span className="hud-title">{M.label}</span></div>
                <p className="mb-3 text-xs text-slate-500">{M.desc}</p>
                <div className="space-y-1.5">
                  {users?.filter((u) => u.role === role).map((u) => (
                    <button key={u.id} onClick={() => signIn(u)} disabled={!!busy}
                      className="flex w-full items-center gap-3 rounded-lg border border-ink-700 bg-ink-900/60 px-3 py-2 text-left transition hover:border-hud/50 hover:bg-hud/5 cursor-pointer">
                      <Avatar name={u.name} />
                      <div className="min-w-0"><div className="truncate text-sm text-white">{u.name}</div><div className="truncate text-[11px] text-slate-500">{u.title} · {u.department}</div></div>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
