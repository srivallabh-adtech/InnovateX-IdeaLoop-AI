"use client";

export type Role = "employee" | "reviewer" | "admin";
export interface User { id: number; name: string; email: string; role: Role; department: string; title: string }
/** What /api/auth/login and /api/auth/change-password return. */
export interface SessionReply { token: string; user: User; expires_at: string; must_change_password: boolean }

const TOKEN = "nexus.token";
const USER = "nexus.user";
const EXPIRES = "nexus.expires";
const MUST_CHANGE = "nexus.pwc";

export const session = {
  get token() { return typeof window === "undefined" ? null : localStorage.getItem(TOKEN); },
  get user(): User | null {
    if (typeof window === "undefined") return null;
    try { return JSON.parse(localStorage.getItem(USER) || "null"); } catch { return null; }
  },
  /** When the server ends this session (ISO time), set at login. */
  get expiresAt(): string | null { return typeof window === "undefined" ? null : localStorage.getItem(EXPIRES); },
  /** True while the user still has a temporary password (they must choose their own first). */
  get mustChange(): boolean { return typeof window !== "undefined" && localStorage.getItem(MUST_CHANGE) === "1"; },
  set(token: string, user: User, expiresAt?: string, mustChange = false) {
    localStorage.setItem(TOKEN, token); localStorage.setItem(USER, JSON.stringify(user));
    if (expiresAt) localStorage.setItem(EXPIRES, expiresAt); else localStorage.removeItem(EXPIRES);
    if (mustChange) localStorage.setItem(MUST_CHANGE, "1"); else localStorage.removeItem(MUST_CHANGE);
  },
  /** Store a reply from sign-in or a password change. */
  apply(r: SessionReply) { this.set(r.token, r.user, r.expires_at, r.must_change_password); },
  clear() { [TOKEN, USER, EXPIRES, MUST_CHANGE].forEach((k) => localStorage.removeItem(k)); },
};

/** Sign out locally and go to the sign-in page; `expired` shows "your session expired" there. */
export function endSession(expired: boolean) {
  if (typeof window === "undefined" || location.pathname.startsWith("/login")) return;
  session.clear();
  location.href = expired ? "/login?expired=1" : "/login";
}

export class ApiError extends Error {
  status: number; detail: any;
  constructor(s: number, m: string, detail: any = null) { super(m); this.status = s; this.detail = detail; }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: any; form?: FormData } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(`/api${path}`, {
    method: opts.method || (opts.body !== undefined || opts.form ? "POST" : "GET"),
    headers,
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
  if (!r.ok) {
    let msg = r.statusText, detail: any = null;
    try { const j = await r.json(); detail = j.detail; msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail); } catch {}
    if (r.status === 401 && session.token && !path.startsWith("/auth/")) endSession(/expired|ended/i.test(msg));
    if (r.status === 403 && r.headers.get("x-nexus-password-change") === "required" && typeof window !== "undefined") {
      localStorage.setItem(MUST_CHANGE, "1");
      if (!location.pathname.startsWith("/change-password")) location.href = "/change-password";
    }
    if (r.status >= 500 && detail == null)   // the proxy or server failed without a reason: say so plainly
      msg = "The server took too long or failed. Please try again; if it keeps happening, check that the Nexus API is running.";
    throw new ApiError(r.status, msg, detail);
  }
  return r.json();
}

export async function waitJob(id: string, onTick?: (j: any) => void, timeoutMs = 600000): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const j = await api(`/jobs/${id}`);
    onTick?.(j);
    if (j.status === "done") return j;
    if (j.status === "failed") throw new Error(j.error || "AI job failed");
    await new Promise((r) => setTimeout(r, 900));
  }
  throw new Error("AI job timed out - it keeps running in the background; try refresh.");
}

export function wsUrl() {
  const env = process.env.NEXT_PUBLIC_NEXUS_WS;
  const base = env || `${location.protocol === "https:" ? "wss" : "ws"}://${location.hostname}:8000/ws`;
  return `${base}?token=${encodeURIComponent(session.token || "")}`;
}

export const money = (n: number | null | undefined) =>
  n == null ? "-" : (n < 0 ? "-$" : "$") + Math.abs(Math.round(n)).toLocaleString();
export const ago = (iso: string) => {
  const t = new Date(/(Z|[+-]\d\d:\d\d)$/.test(iso) ? iso : iso + "Z").getTime();   // server times are UTC, with or without an offset
  const s = Math.max(1, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`; return `${Math.round(s / 86400)}d ago`;
};
