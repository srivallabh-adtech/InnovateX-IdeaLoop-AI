"use client";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { endSession, session, User, wsUrl } from "@/lib/api";

type Toast = { id: number; title: string; body?: string; tone?: "hud" | "ok" | "warn" | "bad" };
type Live = { connected: boolean; online: number; lastEvent: any; jobs: Record<string, any> };
const Ctx = createContext<{ user: User | null; setUser: (u: User | null) => void; toast: (t: Omit<Toast, "id">) => void; live: Live }>(null as any);
export const useApp = () => useContext(Ctx);

function LiveBridge({ user, onToast, setLive }: { user: User | null; onToast: (t: Omit<Toast, "id">) => void; setLive: React.Dispatch<React.SetStateAction<Live>> }) {
  const qc = useQueryClient();
  const timer = useRef<any>(null);
  useEffect(() => {
    if (!user || session.mustChange) return;
    let ws: WebSocket | null = null, alive = true, retry = 0, ping: any;
    const connect = () => {
      ws = new WebSocket(wsUrl());
      ws.onopen = () => { retry = 0; setLive((l) => ({ ...l, connected: true })); ping = setInterval(() => ws?.readyState === 1 && ws.send("ping"), 25000); };
      ws.onclose = (ev) => {
        if (ev.code === 4401) { alive = false; endSession(true); return; }   // server: session expired
        clearInterval(ping); setLive((l) => ({ ...l, connected: false })); if (alive) setTimeout(connect, Math.min(8000, 800 * 2 ** retry++)); };
      ws.onmessage = (m) => {
        const e = JSON.parse(m.data);
        if (e.event === "pong") return;
        if (e.event === "presence") { setLive((l) => ({ ...l, online: e.online })); return; }
        if (e.event === "job") setLive((l) => ({ ...l, jobs: { ...l.jobs, [e.job.id]: e.job } }));
        setLive((l) => ({ ...l, lastEvent: e }));
        if (e.event === "idea_status") onToast({ title: `${e.idea_id} → ${e.status}`, body: `${e.title} · by ${e.by}`, tone: e.status === "Approved" ? "ok" : e.status === "Rejected" ? "bad" : "hud" });
        if (e.event === "idea_analyzed") onToast({ title: `AI scored ${e.idea_id}: ${e.score}/100`, body: `Recommendation: ${e.recommendation}`, tone: "hud" });
        if (e.event === "ticket" && e.ticket) onToast({ title: `${e.ticket.key} → ${e.ticket.state}`, body: e.ticket.agent_state === "running" ? "Desktop agent is implementing" : undefined, tone: "ok" });
        clearTimeout(timer.current);
        timer.current = setTimeout(() => qc.invalidateQueries(), e.event === "job" ? 400 : 120);
      };
    };
    connect();
    return () => { alive = false; clearInterval(ping); ws?.close(); };
  }, [user]);   // a new session (sign-in, password change) reconnects with the new token
  return null;
}

export default function Providers({ children }: { children: React.ReactNode }) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5000, refetchOnWindowFocus: false, retry: 1 } } }));
  const [user, setUserState] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [live, setLive] = useState<Live>({ connected: false, online: 0, lastEvent: null, jobs: {} });
  const path = usePathname();
  const router = useRouter();

  useEffect(() => { setUserState(session.user); setReady(true); }, []);
  useEffect(() => {
    if (!ready) return;
    if (!user && !path.startsWith("/login")) router.replace("/login");
    else if (user && session.mustChange && !path.startsWith("/change-password")) router.replace("/change-password");   // temporary password: choose your own first
  }, [ready, user, path]);
  // sign out exactly when the server-side session ends, even if the page is idle
  useEffect(() => {
    const at = user && session.expiresAt ? Date.parse(session.expiresAt) : NaN;
    if (Number.isNaN(at)) return;
    const ms = at - Date.now();
    if (ms <= 0) { endSession(true); return; }
    if (ms > 2 ** 31 - 1) return;   // longer than setTimeout allows; requests still get 401 then
    const t = setTimeout(() => endSession(true), ms);
    return () => clearTimeout(t);
  }, [user]);

  const toast = useCallback((t: Omit<Toast, "id">) => {
    const id = Date.now() + Math.random();
    setToasts((x) => [...x.slice(-3), { ...t, id }]);
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 5200);
  }, []);
  const setUser = (u: User | null) => { if (!u) session.clear(); setUserState(u); };

  return (
    <QueryClientProvider client={qc}>
      <Ctx.Provider value={{ user, setUser, toast, live }}>
        <LiveBridge user={user} onToast={toast} setLive={setLive} />
        {ready && (user || path.startsWith("/login")) ? children : <div className="hud-bg min-h-screen" />}
        <div className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-80 flex-col gap-2">
          {toasts.map((t) => (
            <div key={t.id} className="panel pointer-events-auto px-4 py-3 shadow-2xl" style={{ borderColor: { hud: "#22d3ee66", ok: "#34d39966", warn: "#fbbf2466", bad: "#f8717166" }[t.tone || "hud"] }}>
              <div className="text-sm font-semibold text-white">{t.title}</div>
              {t.body && <div className="mt-0.5 text-xs text-slate-400">{t.body}</div>}
            </div>
          ))}
        </div>
      </Ctx.Provider>
    </QueryClientProvider>
  );
}
