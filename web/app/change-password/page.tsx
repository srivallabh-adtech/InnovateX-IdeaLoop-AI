"use client";
import { AlertTriangle, ArrowLeft, Boxes, Check, Eye, EyeOff, KeyRound, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useApp } from "@/app/providers";
import { Button } from "@/components/ui";
import { api, ApiError, session, SessionReply } from "@/lib/api";
import { passwordChecks, strength } from "@/lib/password";

/** First sign-in (temporary password: forced) and voluntary password changes. */
export default function ChangePassword() {
  const { user, setUser, toast } = useApp();
  const router = useRouter();
  const [forced, setForced] = useState(false);
  const [cur, setCur] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errs, setErrs] = useState<{ cur?: string; pw?: string[]; pw2?: string }>({});
  const [tried, setTried] = useState(false);

  useEffect(() => { setForced(session.mustChange); }, []);
  if (!user) return null;

  const checks = passwordChecks(pw, user.email, user.name);
  const allOk = checks.every((c) => c.ok);
  const mismatch = !!pw2 && pw !== pw2;
  const level = strength(pw);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true); setError("");
    const fe: typeof errs = {};
    if (!cur) fe.cur = forced ? "Enter the temporary password from your email" : "Enter your current password";
    if (!allOk) fe.pw = ["Meet every rule in the list below"];
    if (!pw2) fe.pw2 = "Type the new password again";
    else if (mismatch) fe.pw2 = "The two passwords don't match";
    setErrs(fe);
    if (fe.cur || fe.pw || fe.pw2) return;
    setBusy(true);
    try {
      const r = await api<SessionReply>("/auth/change-password", { body: { current_password: cur, new_password: pw } });
      session.apply(r);
      setUser(r.user);
      toast({ title: "Password changed", body: forced ? "Welcome to Nexus." : "Other devices were signed out.", tone: "ok" });
      router.replace("/");
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 400) setErrs({ cur: err.message });
      else if (err instanceof ApiError && err.status === 422 && Array.isArray(err.detail))
        setErrs({ pw: err.detail.map((d: any) => String(d.msg)) });
      else setError(err.message || "Could not change the password.");
    } finally { setBusy(false); }
  };

  const eye = (
    <button type="button" onClick={() => setShow(!show)} title={show ? "Hide passwords" : "Show passwords"}
      className="absolute top-2 right-2.5 cursor-pointer text-slate-500 hover:text-hud">{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
  );

  return (
    <div className="hud-bg grid min-h-screen place-items-center p-6">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl border border-hud/40 bg-hud/10"><Boxes className="h-6 w-6 text-hud" /></div>
          <h1 className="text-xl font-semibold text-white">{forced ? `Welcome, ${user.name.split(" ")[0]}` : "Change your password"}</h1>
          <p className="mt-1 text-sm text-slate-400">{forced ? "Choose your own password to finish setting up your account." : "Changing it signs you out on your other devices."}</p>
        </div>
        <form onSubmit={submit} noValidate className="panel panel-corners space-y-4 p-6">
          <div className="hud-title flex items-center gap-2"><KeyRound className="h-3.5 w-3.5" />{forced ? "Set your password" : "New password"}</div>
          {error && <div role="alert" className="flex items-start gap-2 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</div>}
          <label className={`block ${errs.cur ? "field-invalid" : ""}`}>
            <span className="mb-1 block text-xs font-medium text-slate-400">{forced ? "Temporary password (from your email)" : "Current password"}</span>
            <div className="relative">
              <input type={show ? "text" : "password"} autoComplete="current-password" autoFocus className="w-full !pr-9" value={cur} maxLength={200}
                onChange={(e) => { setCur(e.target.value); setErrs({ ...errs, cur: "" }); }} />{eye}
            </div>
            {errs.cur && <span role="alert" className="mt-1 block text-[11px] text-bad">{errs.cur}</span>}
          </label>
          <label className={`block ${errs.pw?.length || (tried && !allOk) ? "field-invalid" : ""}`}>
            <span className="mb-1 block text-xs font-medium text-slate-400">New password</span>
            <div className="relative">
              <input type={show ? "text" : "password"} autoComplete="new-password" className="w-full !pr-9" value={pw} maxLength={128}
                onChange={(e) => { setPw(e.target.value); setErrs({ ...errs, pw: [] }); }} />{eye}
            </div>
            <div className="mt-2 flex gap-1" aria-hidden>{[1, 2, 3, 4].map((n) => <span key={n} className={`h-1 flex-1 rounded-full ${level >= n ? (level >= 4 ? "bg-ok" : level >= 3 ? "bg-hud" : "bg-warn") : "bg-ink-700"}`} />)}</div>
            {errs.pw?.length ? <ul role="alert" className="mt-1 space-y-0.5 text-[11px] text-bad">{errs.pw.map((m) => <li key={m}>· {m}</li>)}</ul> : null}
          </label>
          <ul className="grid grid-cols-1 gap-1 rounded-lg border border-ink-700 bg-ink-900/60 p-3 text-[11.5px] sm:grid-cols-2">
            {checks.map((c) => (
              <li key={c.label} className={`flex items-center gap-1.5 ${c.ok ? "text-ok" : tried ? "text-bad" : "text-slate-500"}`}>
                {c.ok ? <Check className="h-3 w-3 shrink-0" /> : <X className="h-3 w-3 shrink-0" />}{c.label}
              </li>))}
          </ul>
          <label className={`block ${errs.pw2 || mismatch ? "field-invalid" : ""}`}>
            <span className="mb-1 block text-xs font-medium text-slate-400">Confirm new password</span>
            <div className="relative">
              <input type={show ? "text" : "password"} autoComplete="new-password" className="w-full !pr-9" value={pw2} maxLength={128}
                onChange={(e) => { setPw2(e.target.value); setErrs({ ...errs, pw2: "" }); }} />{eye}
            </div>
            {(errs.pw2 || mismatch) && <span role="alert" className="mt-1 block text-[11px] text-bad">{errs.pw2 || "The two passwords don't match"}</span>}
          </label>
          <Button type="submit" loading={busy} className="w-full justify-center">{forced ? "Set password and continue" : "Change password"}</Button>
          {forced
            ? <button type="button" onClick={() => { setUser(null); router.replace("/login"); }} className="w-full cursor-pointer text-center text-[11px] text-slate-500 hover:text-hud">Not you? Sign out</button>
            : <Link href="/" className="flex items-center justify-center gap-1 text-[11px] text-slate-500 hover:text-hud"><ArrowLeft className="h-3 w-3" />Back to Nexus</Link>}
        </form>
      </div>
    </div>
  );
}
