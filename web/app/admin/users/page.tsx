"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, KeyRound, Lock, Mail, Pencil, Search, ShieldAlert, Unlock, UserCheck, UserPlus, UserX } from "lucide-react";
import { useState } from "react";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import { Avatar, Badge, Button, CheckedField, Empty, Modal, Panel, Spinner, Stat } from "@/components/ui";
import { ago, api, ApiError } from "@/lib/api";

type Role = "employee" | "reviewer" | "admin";
interface AdminUser {
  id: number; name: string; email: string; role: Role; department: string; title: string;
  active: boolean; must_change_password: boolean; locked: boolean; locked_until: string | null;
  last_login_at: string | null; password_changed_at: string | null; created_at: string | null;
}
interface PasswordResult { user: AdminUser; delivery: "sent" | "outbox" | "failed"; temporary_password?: string; note?: string }

const ROLES: { id: Role; label: string; desc: string; tone: "slate" | "violet" | "hud" }[] = [
  { id: "employee", label: "Employee", desc: "Submits and improves ideas; builds approved ones", tone: "slate" },
  { id: "reviewer", label: "Reviewer", desc: "Reviews the queue, advises, revises or parks ideas", tone: "violet" },
  { id: "admin", label: "Admin", desc: "Everything, plus final approval and managing users", tone: "hud" },
];
const roleMeta = (r: string) => ROLES.find((x) => x.id === r) || ROLES[0];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const EMPTY = { name: "", email: "", role: "employee" as Role, department: "", title: "" };
type Form = typeof EMPTY;
type Errs = Partial<Record<keyof Form, string>>;

function status(u: AdminUser): { label: string; tone: "ok" | "warn" | "bad" | "slate" } {
  if (!u.active) return { label: "Disabled", tone: "bad" };
  if (u.locked) return { label: "Locked", tone: "bad" };
  if (u.must_change_password) return { label: "Awaiting first sign-in", tone: "warn" };
  return { label: "Active", tone: "ok" };
}

function validate(f: Form): Errs {
  const e: Errs = {};
  if (f.name.trim().length < 2) e.name = f.name.trim() ? "Name needs at least 2 characters" : "Name is required";
  if (!f.email.trim()) e.email = "Email is required";
  else if (!EMAIL_RE.test(f.email.trim())) e.email = "Enter a valid email address, like name@company.com";
  if (f.department.length > 40) e.department = "Department is too long (max 40)";
  if (f.title.length > 80) e.title = "Job title is too long (max 80)";
  return e;
}

function serverFieldErrors(e: unknown): Errs {
  if (!(e instanceof ApiError) || !Array.isArray(e.detail)) return {};
  const out: Errs = {};
  for (const d of e.detail) { const k = d?.loc?.[d.loc.length - 1]; if (k in EMPTY) out[k as keyof Form] = String(d.msg).replace(/^String should match pattern.*/, "Enter a valid value"); }
  return out;
}

function UserForm({ initial, editing, departments, onSaved, onCancel }: {
  initial: Form; editing?: AdminUser; departments: string[]; onSaved: (r: any) => void; onCancel: () => void;
}) {
  const [f, setF] = useState<Form>(initial);
  const [tried, setTried] = useState(false);
  const [srv, setSrv] = useState<Errs>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const local = validate(f);
  const err = (k: keyof Form) => srv[k] || (tried ? local[k] : "");
  const set = (k: keyof Form, v: string) => { setF({ ...f, [k]: v }); setSrv({ ...srv, [k]: "" }); };

  const save = async () => {
    setTried(true); setError("");
    if (Object.keys(local).length) return;
    setBusy(true);
    const body = { name: f.name.trim(), email: f.email.trim(), role: f.role, department: f.department.trim(), title: f.title.trim() };
    try {
      const r = editing ? await api(`/admin/users/${editing.id}`, { method: "PATCH", body }) : await api("/admin/users", { body });
      onSaved(r);
    } catch (e: any) {
      const se = serverFieldErrors(e);
      if (Object.keys(se).length) setSrv(se); else setError(e.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-3.5">
      {error && <div role="alert" className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</div>}
      <div className="grid gap-3.5 sm:grid-cols-2">
        <CheckedField label="Full name" required error={err("name")} count={f.name.trim().length} max={80}>
          <input className="w-full" value={f.name} maxLength={80} autoFocus onChange={(e) => set("name", e.target.value)} placeholder="e.g. Asha Verma" />
        </CheckedField>
        <CheckedField label="Work email" required error={err("email")} hint={editing ? "Changing it signs them out" : "The temporary password is sent here"}>
          <input type="email" className="w-full" value={f.email} maxLength={120} onChange={(e) => set("email", e.target.value)} placeholder="name@company.com" />
        </CheckedField>
        <CheckedField label="Department" error={err("department")} count={f.department.trim().length} max={40}>
          <input className="w-full" list="nexus-departments" value={f.department} maxLength={40} onChange={(e) => set("department", e.target.value)} placeholder="e.g. QA" />
          <datalist id="nexus-departments">{departments.map((d) => <option key={d} value={d} />)}</datalist>
        </CheckedField>
        <CheckedField label="Job title" error={err("title")} count={f.title.trim().length} max={80}>
          <input className="w-full" value={f.title} maxLength={80} onChange={(e) => set("title", e.target.value)} placeholder="e.g. QA Engineer" />
        </CheckedField>
      </div>
      <div>
        <div className="mb-1.5 text-xs font-medium text-slate-400">Role <span className="text-bad">*</span></div>
        <div className="grid gap-2 sm:grid-cols-3">
          {ROLES.map((r) => (
            <button key={r.id} type="button" onClick={() => set("role", r.id)}
              className={`cursor-pointer rounded-lg border p-2.5 text-left transition ${f.role === r.id ? "border-hud/60 bg-hud/10" : "border-ink-700 hover:border-ink-600"}`}>
              <div className={`text-sm font-medium ${f.role === r.id ? "text-hud" : "text-white"}`}>{r.label}</div>
              <div className="mt-0.5 text-[11px] leading-snug text-slate-500">{r.desc}</div>
            </button>))}
        </div>
        {editing && editing.role !== f.role && <p className="mt-1.5 text-[11px] text-warn">Changing the role signs them out; the new access applies at their next sign-in.</p>}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-ink-700 pt-3.5">
        {!editing && <span className="mr-auto text-[11px] text-slate-500">They get a temporary password and must choose their own at first sign-in.</span>}
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button loading={busy} onClick={save}>{editing ? "Save changes" : <><UserPlus className="h-4 w-4" />Add user</>}</Button>
      </div>
    </div>
  );
}

function PasswordNotice({ r, onClose }: { r: PasswordResult; onClose: () => void }) {
  const { toast } = useApp();
  const copy = async () => { await navigator.clipboard.writeText(r.temporary_password || ""); toast({ title: "Temporary password copied", tone: "ok" }); };
  return (
    <div className="space-y-4">
      {r.delivery === "sent" ? (
        <div className="flex items-start gap-3 rounded-lg border border-ok/30 bg-ok/10 p-3 text-sm text-ok">
          <Mail className="mt-0.5 h-4 w-4 shrink-0" /><div>A temporary password was emailed to <b>{r.user.email}</b>. They must choose their own password at first sign-in.</div>
        </div>
      ) : (
        <>
          <div className="flex items-start gap-3 rounded-lg border border-warn/40 bg-warn/10 p-3 text-xs text-warn"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><div>{r.note}</div></div>
          <div>
            <div className="mb-1 text-xs text-slate-400">Temporary password for <b className="text-white">{r.user.email}</b></div>
            <div className="flex items-center gap-2">
              <code className="num flex-1 rounded-lg border border-hud/40 bg-ink-950 px-3 py-2.5 text-base tracking-wider text-hud select-all">{r.temporary_password}</code>
              <Button variant="ghost" onClick={copy}><Copy className="h-4 w-4" />Copy</Button>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500">Shown only this once. It works for one sign-in, then they must set their own password.</p>
          </div>
        </>
      )}
      <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
    </div>
  );
}

function AuditLog() {
  const { data, isLoading } = useQuery({ queryKey: ["admin-audit"], queryFn: () => api("/admin/audit?limit=300"), refetchInterval: 15000 });
  const tone = (a: string) => /failed|locked|blocked/.test(a) ? "bad" : /reset|updated|unlocked/.test(a) ? "warn" : /created|changed/.test(a) ? "ok" : "slate";
  if (isLoading) return <Spinner label="Loading audit log..." />;
  if (!data?.length) return <Empty>No security events yet.</Empty>;
  return (
    <div className="max-h-[60vh] overflow-auto">
      <table className="w-full text-left text-[12.5px]">
        <thead className="sticky top-0 bg-ink-900 text-[11px] uppercase tracking-wider text-slate-500"><tr><th className="py-2 pr-3">When</th><th className="pr-3">Event</th><th className="pr-3">Account</th><th className="pr-3">By</th><th className="pr-3">Detail</th><th>IP</th></tr></thead>
        <tbody>{data.map((r: any) => (
          <tr key={r.id} className="border-t border-ink-700/70 align-top">
            <td className="py-1.5 pr-3 whitespace-nowrap text-slate-400" title={new Date(r.at).toLocaleString()}>{ago(r.at)}</td>
            <td className="pr-3"><Badge tone={tone(r.action) as any}>{r.action.replace(/_/g, " ")}</Badge></td>
            <td className="pr-3 text-slate-200">{r.target}</td>
            <td className="pr-3 text-slate-400">{r.actor.replace(/ <.*>$/, "")}</td>
            <td className="pr-3 text-slate-400">{r.detail}</td>
            <td className="num text-slate-500">{r.ip}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

function EmailSetup({ mail }: { mail: any }) {
  const { user, toast } = useApp();
  const qc = useQueryClient();
  const [to, setTo] = useState(user?.email || "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<null | { ok: boolean; text: string }>(null);
  const send = async () => {
    setBusy(true); setResult(null);
    try {
      const r = await api("/admin/email-test", { body: { to: to.trim() } });
      if (r.delivery === "sent") { setResult({ ok: true, text: `Test email sent to ${r.to}. Check the inbox (and spam folder).` }); toast({ title: "Test email sent", tone: "ok" }); }
      else if (r.delivery === "outbox") setResult({ ok: false, text: "No email server is set up yet, so the test email was only saved in server/outbox." });
      else setResult({ ok: false, text: r.error || "Sending failed." });
    } catch (e: any) { setResult({ ok: false, text: e.message }); } finally { setBusy(false); qc.invalidateQueries({ queryKey: ["admin-audit"] }); }
  };
  const on = mail.smtp_configured;
  return (
    <div className={`rounded-lg border px-3 py-2.5 text-xs ${on ? "border-ok/30 bg-ok/5" : "border-warn/30 bg-warn/5"}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className={`flex min-w-0 flex-1 items-start gap-2 ${on ? "text-ok" : "text-warn"}`}>
          <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {on
            ? <div>Email is on: welcome and reset emails are sent from <b>{mail.sender}</b> through <code className="text-slate-300">{mail.host}</code>.{mail.method === "smtp" && !mail.password_set && " No email password is set; most servers need one."}</div>
            : mail.unknown_api
              ? <div><code className="text-slate-300">NEXUS_MAIL_API={mail.unknown_api}</code> is not a supported email service. Use <code className="text-slate-300">brevo</code> or <code className="text-slate-300">resend</code>. Until then, temporary passwords are shown to you here.</div>
            : mail.waiting_for_password && mail.method !== "smtp" && mail.host?.includes("HTTPS")
              ? <div>Almost there: email is set to go through <b>{mail.host}</b> but <code className="text-slate-300">NEXUS_MAIL_API_KEY</code> is not set. Add the key from that service (on the server's environment or in <code className="text-slate-300">server/mail.env</code>), then click Send test email.</div>
            : mail.waiting_for_password
              ? <div>Almost there: <code className="text-slate-300">server/mail.env</code> is set up for <b>{mail.host}</b> but has no password yet. Put the email password (for Gmail: an App Password) after <code className="text-slate-300">NEXUS_SMTP_PASSWORD=</code>, save, then click Send test email. Until then, temporary passwords are shown to you here.</div>
              : <div>No email server is set up, so welcome and reset emails are saved in <code className="text-slate-300">server/outbox</code> and you see each temporary password once to hand over. To email them, fill in <code className="text-slate-300">server/mail.env</code> (copy <code className="text-slate-300">server/mail.env.example</code>; see the README).</div>}
        </div>
        <div className="flex items-center gap-2">
          <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="send test to..." className="w-56 !py-1 text-xs" maxLength={120} />
          <Button size="sm" variant="ghost" loading={busy} onClick={send} disabled={!to.trim()}><Mail className="h-3.5 w-3.5" />Send test email</Button>
        </div>
      </div>
      {result && <div role="status" className={`mt-2 border-t border-ink-700 pt-2 ${result.ok ? "text-ok" : "text-bad"}`}>{result.text}</div>}
    </div>
  );
}

export default function UsersAdmin() {
  const { user, toast } = useApp();
  const qc = useQueryClient();
  const { data: users, isLoading, error } = useQuery<AdminUser[]>({ queryKey: ["admin-users"], queryFn: () => api("/admin/users"), enabled: user?.role === "admin" });
  const { data: mail } = useQuery({ queryKey: ["admin-email"], queryFn: () => api("/admin/email-status"), enabled: user?.role === "admin" });
  const [tab, setTab] = useState<"users" | "audit">("users");
  const [q, setQ] = useState("");
  const [roleF, setRoleF] = useState("all");
  const [statusF, setStatusF] = useState("all");
  const [modal, setModal] = useState<null | { kind: "add" } | { kind: "edit"; u: AdminUser } | { kind: "result"; r: PasswordResult; title: string } | { kind: "confirm"; u: AdminUser; action: "reset" | "disable" | "enable" }>(null);
  const [busy, setBusy] = useState(false);

  if (user?.role !== "admin") return <Panel title="Users & Access"><Empty>Only admins can manage users.</Empty></Panel>;

  const refresh = () => { qc.invalidateQueries({ queryKey: ["admin-users"] }); qc.invalidateQueries({ queryKey: ["admin-audit"] }); qc.invalidateQueries({ queryKey: ["users"] }); };
  const departments = Array.from(new Set((users || []).map((u) => u.department).filter(Boolean))).sort();
  const list = (users || []).filter((u) => {
    const s = status(u).label;
    return (roleF === "all" || u.role === roleF)
      && (statusF === "all" || (statusF === "active" ? s === "Active" : statusF === "pending" ? s === "Awaiting first sign-in" : statusF === "locked" ? s === "Locked" : s === "Disabled"))
      && (!q || `${u.name} ${u.email} ${u.department} ${u.title}`.toLowerCase().includes(q.toLowerCase()));
  });
  const count = (fn: (u: AdminUser) => boolean) => (users || []).filter(fn).length;

  const act = async (u: AdminUser, action: "reset" | "disable" | "enable" | "unlock") => {
    setBusy(true);
    try {
      if (action === "reset") {
        const r = await api<PasswordResult>(`/admin/users/${u.id}/reset-password`, { body: {} });
        setModal({ kind: "result", r, title: "Password reset" });
      } else if (action === "unlock") {
        await api(`/admin/users/${u.id}/unlock`, { body: {} }); toast({ title: `${u.name} unlocked`, tone: "ok" }); setModal(null);
      } else {
        await api(`/admin/users/${u.id}`, { method: "PATCH", body: { active: action === "enable" } });
        toast({ title: `${u.name} ${action === "enable" ? "enabled" : "disabled"}`, body: action === "disable" ? "Signed out everywhere; can't sign in until enabled." : undefined, tone: action === "enable" ? "ok" : "warn" });
        setModal(null);
      }
      refresh();
    } catch (e: any) { toast({ title: "Could not update the user", body: e.message, tone: "bad" }); setModal(null); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <PageHeader title="Users & Access" sub="Add people, set their role and manage sign-in. Every change is recorded in the audit log."
        right={<Button onClick={() => setModal({ kind: "add" })}><UserPlus className="h-4 w-4" />Add user</Button>} />
      {mail && <EmailSetup mail={mail} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="People" value={users?.length ?? "-"} icon={<UserCheck className="h-4 w-4" />} />
        <Stat label="Active" value={count((u) => status(u).label === "Active")} tone="ok" />
        <Stat label="Awaiting first sign-in" value={count((u) => u.must_change_password && u.active)} tone="warn" />
        <Stat label="Locked or disabled" value={count((u) => u.locked || !u.active)} tone="bad" />
      </div>
      <div className="flex gap-1 border-b border-ink-700">
        {(["users", "audit"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`-mb-px cursor-pointer border-b-2 px-3 py-2 text-sm ${tab === t ? "border-hud text-hud" : "border-transparent text-slate-400 hover:text-white"}`}>{t === "users" ? "People" : "Audit log"}</button>))}
      </div>
      {tab === "audit" ? <Panel title="Security audit log"><AuditLog /></Panel> : (
        <Panel title={`People · ${list.length}`} right={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative"><Search className="absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email, team" className="w-56 !py-1 !pl-8 text-xs" /></div>
            <select value={roleF} onChange={(e) => setRoleF(e.target.value)} className="!py-1 text-xs"><option value="all">All roles</option>{ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select>
            <select value={statusF} onChange={(e) => setStatusF(e.target.value)} className="!py-1 text-xs"><option value="all">Any status</option><option value="active">Active</option><option value="pending">Awaiting first sign-in</option><option value="locked">Locked</option><option value="disabled">Disabled</option></select>
          </div>}>
          {isLoading ? <Spinner label="Loading people..." /> : error ? <Empty>{(error as Error).message}</Empty> : !list.length ? <Empty>No one matches these filters.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="text-[11px] uppercase tracking-wider text-slate-500"><tr><th className="py-2 pr-3">Person</th><th className="pr-3">Role</th><th className="pr-3">Team</th><th className="pr-3">Status</th><th className="pr-3">Last sign-in</th><th className="text-right">Actions</th></tr></thead>
                <tbody>{list.map((u) => {
                  const st = status(u), me = u.id === user.id;
                  return (
                    <tr key={u.id} className="border-t border-ink-700/70">
                      <td className="py-2 pr-3"><div className="flex items-center gap-2.5"><Avatar name={u.name} size={28} /><div className="min-w-0"><div className="truncate text-white">{u.name}{me && <span className="ml-1.5 text-[10px] text-slate-500">(you)</span>}</div><div className="truncate text-[11px] text-slate-500">{u.email}</div></div></div></td>
                      <td className="pr-3"><Badge tone={roleMeta(u.role).tone}>{roleMeta(u.role).label}</Badge></td>
                      <td className="pr-3 text-slate-400"><div>{u.department || "-"}</div><div className="text-[11px] text-slate-500">{u.title}</div></td>
                      <td className="pr-3"><Badge tone={st.tone}>{st.label === "Locked" && <Lock className="h-3 w-3" />}{st.label}</Badge></td>
                      <td className="pr-3 text-slate-400" title={u.last_login_at ? new Date(u.last_login_at).toLocaleString() : ""}>{u.last_login_at ? ago(u.last_login_at) : <span className="text-slate-600">never</span>}</td>
                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex gap-1">
                          <Button size="sm" variant="ghost" title="Edit" onClick={() => setModal({ kind: "edit", u })}><Pencil className="h-3.5 w-3.5" /></Button>
                          {u.locked && <Button size="sm" variant="ghost" title="Unlock" loading={busy} onClick={() => act(u, "unlock")}><Unlock className="h-3.5 w-3.5" /></Button>}
                          <Button size="sm" variant="ghost" title="Reset password" onClick={() => setModal({ kind: "confirm", u, action: "reset" })}><KeyRound className="h-3.5 w-3.5" /></Button>
                          {!me && (u.active
                            ? <Button size="sm" variant="ghost" title="Disable" onClick={() => setModal({ kind: "confirm", u, action: "disable" })}><UserX className="h-3.5 w-3.5" /></Button>
                            : <Button size="sm" variant="ghost" title="Enable" onClick={() => setModal({ kind: "confirm", u, action: "enable" })}><CheckCircle2 className="h-3.5 w-3.5" /></Button>)}
                        </div>
                      </td>
                    </tr>);
                })}</tbody>
              </table>
            </div>)}
        </Panel>)}

      <Modal open={modal?.kind === "add"} onClose={() => setModal(null)} title="Add a user" wide>
        {modal?.kind === "add" && <UserForm initial={EMPTY} departments={departments} onCancel={() => setModal(null)}
          onSaved={(r: PasswordResult) => { refresh(); setModal({ kind: "result", r, title: `${r.user.name} added` }); }} />}
      </Modal>
      <Modal open={modal?.kind === "edit"} onClose={() => setModal(null)} title="Edit user" wide>
        {modal?.kind === "edit" && <UserForm editing={modal.u} departments={departments} onCancel={() => setModal(null)}
          initial={{ name: modal.u.name, email: modal.u.email, role: modal.u.role, department: modal.u.department, title: modal.u.title }}
          onSaved={() => { refresh(); setModal(null); toast({ title: "User updated", tone: "ok" }); }} />}
      </Modal>
      <Modal open={modal?.kind === "result"} onClose={() => setModal(null)} title={modal?.kind === "result" ? modal.title : ""}>
        {modal?.kind === "result" && <PasswordNotice r={modal.r} onClose={() => setModal(null)} />}
      </Modal>
      <Modal open={modal?.kind === "confirm"} onClose={() => setModal(null)} title={modal?.kind === "confirm" ? { reset: "Reset password?", disable: "Disable this account?", enable: "Enable this account?" }[modal.action] : ""}>
        {modal?.kind === "confirm" && (
          <div className="space-y-4 text-sm text-slate-300">
            <p>{{
              reset: `${modal.u.name} gets a new temporary password by email, is signed out everywhere and must choose a new password at the next sign-in. Their old password stops working now.`,
              disable: `${modal.u.name} is signed out everywhere and can't sign in until an admin enables the account again. Their ideas and history stay.`,
              enable: `${modal.u.name} can sign in again with their current password.`,
            }[modal.action]}</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setModal(null)}>Cancel</Button>
              <Button variant={modal.action === "disable" ? "danger" : "primary"} loading={busy} onClick={() => act(modal.u, modal.action)}>
                {{ reset: "Reset password", disable: "Disable", enable: "Enable" }[modal.action]}
              </Button>
            </div>
          </div>)}
      </Modal>
    </div>
  );
}
