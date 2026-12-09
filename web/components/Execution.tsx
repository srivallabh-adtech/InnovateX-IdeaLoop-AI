"use client";
import { useQuery } from "@tanstack/react-query";
import { Plus, Rocket, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp } from "@/app/providers";
import { api } from "@/lib/api";
import { Avatar, Badge, Button, Panel, Progress } from "./ui";

const MS = ["todo", "doing", "done"];

export function ExecutionEditor({ idea, onChange }: { idea: any; onChange: () => void }) {
  const { toast } = useApp();
  const { data: users } = useQuery({ queryKey: ["users"], queryFn: () => api("/users") });
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [owner, setOwner] = useState<number | "">("");
  const [metrics, setMetrics] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setMetrics(idea.impact.length ? idea.impact : []); }, [idea.id, JSON.stringify(idea.impact)]);

  const add = async () => {
    if (!title.trim()) return;
    try { await api(`/ideas/${idea.id}/milestones`, { body: { title, due_date: due, owner_id: owner || null } }); setTitle(""); setDue(""); onChange(); }
    catch (e: any) { toast({ title: "Cannot add milestone", body: e.message, tone: "bad" }); }
  };
  const setMs = async (id: number, patch: any) => { try { await api(`/milestones/${id}`, { method: "PATCH", body: patch }); onChange(); } catch (e: any) { toast({ title: "Cannot update milestone", body: e.message, tone: "bad" }); } };
  const del = async (id: number) => { try { await api(`/milestones/${id}`, { method: "DELETE" }); onChange(); } catch (e: any) { toast({ title: "Cannot delete milestone", body: e.message, tone: "bad" }); } };
  const readOnly = idea.can ? !idea.can.execute : false;   // server decides: author, assignee, reviewer or admin
  const saveMetrics = async () => {
    setBusy(true);
    try { await api(`/ideas/${idea.id}/impact`, { method: "PUT", body: metrics.map((m) => ({ ...m, baseline: +m.baseline || 0, planned: +m.planned || 0, realized: m.realized === "" || m.realized == null ? null : +m.realized, value_per_unit: +m.value_per_unit || 0 })) }); toast({ title: "Impact saved", tone: "ok" }); onChange(); }
    catch (e: any) { toast({ title: "Invalid metrics", body: e.message, tone: "bad" }); } finally { setBusy(false); }
  };
  const upd = (i: number, k: string, v: any) => setMetrics(metrics.map((m, n) => (n === i ? { ...m, [k]: v } : m)));
  const assignee = idea.ticket?.assignee_id ? users?.find((u: any) => u.id === idea.ticket.assignee_id) : idea.author;

  return (
    <Panel title={<span className="flex items-center gap-2"><Rocket className="h-3 w-3" />M5 · Implementation tracking</span>} corners
      right={<><Badge tone="violet">owner: {assignee?.name || "-"}</Badge>{idea.ticket && <Badge tone="ok">{idea.ticket.key} · {idea.ticket.state}</Badge>}</>}>
      {readOnly && <div className="mb-2 text-[11px] text-slate-500">View only: the author, the ticket assignee, reviewers and admins can update execution.</div>}
      <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">
      <div className="mb-3 flex items-center gap-3"><Progress value={idea.progress} /><span className="num text-sm text-white">{idea.progress}%</span></div>
      <div className="space-y-1.5">
        {idea.milestones.map((m: any) => (
          <div key={m.id} className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/50 px-2.5 py-1.5 text-sm">
            <select value={m.status} onChange={(e) => setMs(m.id, { status: e.target.value })} className="!py-0.5 !px-1.5 text-xs">{MS.map((s) => <option key={s}>{s}</option>)}</select>
            <span className={`flex-1 ${m.status === "done" ? "text-slate-500 line-through" : "text-slate-200"}`}>{m.title}</span>
            {m.owner && <Avatar name={m.owner.name} size={20} />}
            <span className="num text-[11px] text-slate-500">{m.due_date}</span>
            <button onClick={() => del(m.id)} className="text-slate-600 hover:text-bad cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>))}
        <div className="flex gap-2 pt-1">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New milestone" className="flex-1 text-sm" onKeyDown={(e) => e.key === "Enter" && add()} />
          <select value={owner} onChange={(e) => setOwner(e.target.value ? +e.target.value : "")} className="text-xs"><option value="">owner…</option>{users?.map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="text-xs" />
          <Button size="sm" onClick={add}><Plus className="h-3.5 w-3.5" /></Button>
        </div>
      </div>
      <div className="mt-5">
        <div className="mb-1.5 flex items-center justify-between"><span className="hud-title">Planned vs realized impact</span>
          <Button size="sm" variant="ghost" onClick={() => setMetrics([...metrics, { name: "", unit: "hours", period: "per month", baseline: 0, planned: 0, realized: "", realized_simulated: true, value_per_unit: 0 }])}><Plus className="h-3 w-3" />metric</Button></div>
        {metrics.length > 0 && (
          <table className="w-full text-xs">
            <thead><tr className="text-left text-[10px] uppercase tracking-wider text-slate-500"><th>Metric</th><th>Unit</th><th>Period</th><th>Baseline</th><th>Planned</th><th>Realized</th><th>Sim?</th><th>$/unit</th><th>Attain.</th></tr></thead>
            <tbody>{metrics.map((m, i) => (
              <tr key={i}>
                <td className="pr-1 py-1"><input className="w-full !py-1 text-xs" value={m.name} onChange={(e) => upd(i, "name", e.target.value)} /></td>
                <td className="pr-1"><input className="w-16 !py-1 text-xs" value={m.unit} onChange={(e) => upd(i, "unit", e.target.value)} /></td>
                <td className="pr-1"><input className="w-24 !py-1 text-xs" value={m.period} onChange={(e) => upd(i, "period", e.target.value)} /></td>
                {["baseline", "planned", "realized"].map((k) => <td key={k} className="pr-1"><input className="w-16 !py-1 text-xs num" value={m[k] ?? ""} onChange={(e) => upd(i, k, e.target.value)} /></td>)}
                <td className="pr-1 text-center"><input type="checkbox" checked={m.realized_simulated} onChange={(e) => upd(i, "realized_simulated", e.target.checked)} title="Realized value is simulated (fictional demo)" /></td>
                <td className="pr-1"><input className="w-14 !py-1 text-xs num" value={m.value_per_unit} onChange={(e) => upd(i, "value_per_unit", e.target.value)} /></td>
                <td className="num text-ok">{m.attainment_pct != null ? `${m.attainment_pct}%` : "-"}</td>
              </tr>))}</tbody>
          </table>)}
        {metrics.length > 0 && <div className="mt-2 flex items-center justify-between"><span className="text-[10.5px] text-slate-500">Planned and realized must share unit + period. Tick “Sim?” for fictional observations.</span><Button size="sm" loading={busy} onClick={saveMetrics}><Save className="h-3.5 w-3.5" />Save impact</Button></div>}
      </div>
      </fieldset>
    </Panel>
  );
}
