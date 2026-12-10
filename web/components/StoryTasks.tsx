"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Circle, CircleDot, ExternalLink, Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useApp } from "@/app/providers";
import { api } from "@/lib/api";
import { Avatar, Badge, Button, Progress, Spinner } from "./ui";

const STATUS = [
  { k: "todo", l: "To do", I: Circle, c: "text-slate-400" },
  { k: "doing", l: "Doing", I: CircleDot, c: "text-violet" },
  { k: "done", l: "Done", I: Check, c: "text-ok" },
] as const;

/** Side panel for one board item: the approved idea is the user story, the milestones are its tasks. */
export default function StoryTasks({ ticket, onClose }: { ticket: any; onClose: () => void }) {
  const { toast } = useApp();
  const qc = useQueryClient();
  const id = ticket.idea.id;
  const { data: idea } = useQuery({ queryKey: ["idea", id], queryFn: () => api(`/ideas/${id}`) });
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const canEdit = idea?.can?.execute === true;

  const run = async (what: string, call: () => Promise<any>) => {
    setBusy(true);
    try { await call(); }
    catch (e: any) { toast({ title: `Could not ${what}`, body: e.message, tone: "bad" }); }
    finally { setBusy(false); qc.invalidateQueries({ queryKey: ["idea", id] }); qc.invalidateQueries({ queryKey: ["tickets"] }); }
  };
  const add = () => {
    const t = title.trim();
    if (!t) return;
    run("add the task", () => api(`/ideas/${id}/milestones`, { body: { title: t } })).then(() => setTitle(""));
  };
  const patch = (m: any, body: any) => run("update the task", () => api(`/milestones/${m.id}`, { method: "PATCH", body }));
  const remove = (m: any) => { if (confirm(`Delete the task "${m.title}"?`)) run("delete the task", () => api(`/milestones/${m.id}`, { method: "DELETE" })); };

  const tasks: any[] = idea?.milestones || [];
  const done = tasks.filter((m) => m.status === "done").length;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40" onClick={onClose}>
      <aside className="panel flex h-full w-full max-w-[480px] flex-col !rounded-none !rounded-l-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-ink-700 p-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px]"><span className="num font-semibold text-hud">{ticket.key}</span><Badge>User story</Badge><Badge tone="violet">{ticket.state}</Badge></div>
            <div className="mt-1 text-[15px] font-semibold leading-snug text-white">{ticket.idea.title}</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
              <span className="flex items-center gap-1.5"><Avatar name={ticket.assignee?.name} size={16} />{ticket.assignee?.name || "Unassigned"}</span>
              {ticket.idea.score != null && <Badge tone="hud">AI {ticket.idea.score}</Badge>}
              <Link href={`/ideas/${id}`} className="flex items-center gap-1 text-hud hover:underline">Open idea <ExternalLink className="h-3 w-3" /></Link>
            </div>
          </div>
          <button onClick={onClose} title="Close" className="cursor-pointer text-slate-500 hover:text-hud"><X className="h-5 w-5" /></button>
        </div>

        <div className="flex-1 overflow-auto p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="hud-title">Tasks</div>
            <span className="num text-[11px] text-slate-400">{done}/{tasks.length} done</span>
          </div>
          {tasks.length > 0 && <Progress value={tasks.length ? (done / tasks.length) * 100 : 0} className="mb-3" />}
          {!idea ? <Spinner /> : (
            <div className="space-y-1.5">
              {tasks.map((m) => {
                const st = STATUS.find((x) => x.k === m.status) || STATUS[0];
                const next = STATUS[(STATUS.indexOf(st) + 1) % STATUS.length];
                return (
                  <div key={m.id} className="group flex items-start gap-2 rounded-lg border border-ink-700 bg-ink-850 p-2">
                    <button disabled={!canEdit || busy} onClick={() => patch(m, { status: next.k })} title={`${st.l}. Click for ${next.l}`}
                      className={clsx("mt-1.5 cursor-pointer disabled:cursor-default", st.c)}><st.I className="h-4 w-4" /></button>
                    <div className="min-w-0 flex-1">
                      <input defaultValue={m.title} key={m.title} disabled={!canEdit} maxLength={200}
                        onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== m.title) patch(m, { title: v }); else e.target.value = m.title; }}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        className={clsx("w-full !border-transparent !bg-transparent !px-1 !py-1 text-[13px] hover:!border-ink-600 focus:!border-hud", m.status === "done" && "text-slate-500 line-through")} />
                      <div className="flex flex-wrap items-center gap-2 px-1 text-[10.5px] text-slate-500">
                        <select value={m.status} disabled={!canEdit || busy} onChange={(e) => patch(m, { status: e.target.value })} className="!px-1.5 !py-0.5 text-[10.5px]">
                          {STATUS.map((x) => <option key={x.k} value={x.k}>{x.l}</option>)}
                        </select>
                        <label className="flex items-center gap-1">due
                          <input type="date" value={m.due_date || ""} disabled={!canEdit} onChange={(e) => patch(m, { due_date: e.target.value })} className="!px-1.5 !py-0.5 text-[10.5px]" /></label>
                        {m.owner && <span className="flex items-center gap-1"><Avatar name={m.owner.name} size={14} />{m.owner.name}</span>}
                      </div>
                    </div>
                    {canEdit && <button onClick={() => remove(m)} disabled={busy} title="Delete task"
                      className="mt-1.5 cursor-pointer text-slate-600 opacity-0 transition group-hover:opacity-100 hover:text-bad"><Trash2 className="h-4 w-4" /></button>}
                  </div>);
              })}
              {!tasks.length && <div className="rounded-lg border border-dashed border-ink-700 py-6 text-center text-[12px] text-slate-500">No tasks yet.</div>}
            </div>)}
        </div>

        {canEdit ? (
          <div className="border-t border-ink-700 p-3">
            <div className="flex gap-2">
              <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} maxLength={200}
                placeholder="Add a task, e.g. Write the masking rules" className="flex-1 text-sm" />
              <Button onClick={add} disabled={!title.trim()} loading={busy}><Plus className="h-4 w-4" />Add</Button>
            </div>
            <p className="mt-2 text-[10.5px] text-slate-500">The first tasks come from the AI's MVP scope and next steps. Rename, add or delete them freely.</p>
          </div>
        ) : idea && <p className="border-t border-ink-700 p-3 text-[11px] text-slate-500">Only the idea's author, the assignee, reviewers and admins can change these tasks.</p>}
      </aside>
    </div>
  );
}
