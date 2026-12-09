"use client";
import { AlertTriangle, Boxes, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useApp } from "@/app/providers";
import { Button } from "@/components/ui";
import { api, ApiError, session, SessionReply } from "@/lib/api";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export default function Login() {
  const { setUser } = useApp();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErr, setFieldErr] = useState<{ email?: string; password?: string }>({});
  const [notice, setNotice] = useState("");
  const pwRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.has("expired")) setNotice("Your session ended. Please sign in again.");
    if (q.has("changed")) setNotice("Password changed. Sign in with your new password.");
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const fe: typeof fieldErr = {};
    if (!email.trim()) fe.email = "Enter your work email";
    else if (!EMAIL_RE.test(email.trim())) fe.email = "Enter a valid email address, like name@company.com";
    if (!password) fe.password = "Enter your password";
    setFieldErr(fe); setError("");
    if (fe.email || fe.password) return;
    setBusy(true);
    try {
      const r = await api<SessionReply>("/auth/login", { body: { email: email.trim(), password } });
      session.apply(r);
      setUser(r.user);
      router.replace(r.must_change_password ? "/change-password" : "/");
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 422) setError("Enter your email and password.");
      else setError(err.message || "Could not sign in.");
      setPassword(""); pwRef.current?.focus();
    } finally { setBusy(false); }
  };

  return (
    <div className="hud-bg grid min-h-screen place-items-center p-6">
      <div className="w-full max-w-md">
        <div className="mb-7 text-center">
          <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-2xl border border-hud/40 bg-hud/10 shadow-[0_0_60px_-10px_#22d3ee]">
            <Boxes className="h-8 w-8 text-hud" />
          </div>
          <h1 className="text-3xl font-bold tracking-[0.3em] text-white glow-text">NEXUS</h1>
          <p className="mt-2 text-sm text-slate-400">IdeaLoop AI · from raw idea to measured business impact</p>
        </div>
        <form onSubmit={submit} noValidate className="panel panel-corners space-y-4 p-6">
          <div>
            <div className="hud-title">Sign in</div>
            <p className="mt-1 text-xs text-slate-500">Use the email and password from your Nexus welcome email.</p>
          </div>
          {notice && <div className="rounded-lg border border-hud/30 bg-hud/10 px-3 py-2 text-xs text-hud">{notice}</div>}
          {error && <div role="alert" className="flex items-start gap-2 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</div>}
          <label className={`block ${fieldErr.email ? "field-invalid" : ""}`}>
            <span className="mb-1 block text-xs font-medium text-slate-400">Work email</span>
            <div className="relative">
              <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
              <input type="email" autoComplete="username" autoFocus className="w-full !pl-9" value={email} maxLength={120}
                onChange={(e) => { setEmail(e.target.value); setFieldErr({ ...fieldErr, email: "" }); }} placeholder="name@company.com" />
            </div>
            {fieldErr.email && <span role="alert" className="mt-1 block text-[11px] text-bad">{fieldErr.email}</span>}
          </label>
          <label className={`block ${fieldErr.password ? "field-invalid" : ""}`}>
            <span className="mb-1 block text-xs font-medium text-slate-400">Password</span>
            <div className="relative">
              <LockKeyhole className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
              <input ref={pwRef} type={show ? "text" : "password"} autoComplete="current-password" className="w-full !px-9" value={password} maxLength={200}
                onChange={(e) => { setPassword(e.target.value); setFieldErr({ ...fieldErr, password: "" }); }} />
              <button type="button" onClick={() => setShow(!show)} title={show ? "Hide password" : "Show password"}
                className="absolute top-2 right-2.5 cursor-pointer text-slate-500 hover:text-hud">{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
            </div>
            {fieldErr.password && <span role="alert" className="mt-1 block text-[11px] text-bad">{fieldErr.password}</span>}
          </label>
          <Button type="submit" loading={busy} className="w-full justify-center">Sign in</Button>
          <p className="text-center text-[11px] text-slate-500">Forgot your password or locked out? Ask your Nexus administrator to reset it.</p>
        </form>
        <p className="mt-4 text-center text-[11px] text-slate-600">Accounts are created by an administrator. There is no self sign-up.</p>
      </div>
    </div>
  );
}
