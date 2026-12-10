"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Bot, ChevronsUp, ChevronUp, Equal, ChevronDown, FolderGit2, ListChecks, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import StoryTasks from "@/components/StoryTasks";
import { Avatar, Badge, Progress, Spinner } from "@/components/ui";
import { ago, api } from "@/lib/api";

const COLS = [
  { state: "New", hint: "Approved, not started", color: "#38bdf8" },
  { state: "Active", hint: "In progress · agent or team", color: "#a78bfa" },
  { state: "Resolved", hint: "Implemented, measuring impact", color: "#34d399" },
  { state: "Closed", hint: "Impact verified (admin)", color: "#64748b" },
];
const PRI = { 1: { I: ChevronsUp, c: "text-bad", t: "Critical" }, 2: { I: ChevronUp, c: "text-warn", t: "High" }, 3: { I: Equal, c: "text-hud", t: "Medium" }, 4: { I: ChevronDown, c: "text-slate-400", t: "Low" } } as any;

export default function Board() {
  const { user, toast } = useApp();
  const qc = useQueryClient();
  const { data: tickets } = useQuery({ queryKey: ["tickets"], queryFn: () => api("/tickets") });
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [area, setArea] = useState("All");
  const [openId, setOpenId] = useState<number | null>(null);   // the story whose tasks are shown
  if (!tickets) return <Spinner label="Loading boards..." />;
  const areas = ["All", ...Array.from(new Set(tickets.map((t: any) => t.area)))];
  const shown = tickets.filter((t: any) => (area === "All" || t.area === area) && (!q || `${t.key} ${t.idea.title}`.toLowerCase().includes(q.toLowerCase())));

  const move = async (id: number, state: string) => {
    const t = tickets.find((x: any) => x.id === id);
    if (!t || t.state === state) return;
    qc.setQueryData(["tickets"], tickets.map((x: any) => (x.id === id ? { ...x, state } : x)));
    try { await api(`/tickets/${id}`, { method: "PATCH", body: { state } }); toast({ title: `${t.key} → ${state}`, tone: "ok" }); }
    catch (e: any) { toast({ title: "Move rejected", body: e.message, tone: "bad" }); }
    qc.invalidateQueries();
  };

  return (
    <div>
      <PageHeader title="Boards" sub={user?.role === "employee" ? "Your approved ideas as user stories. Click a card for its tasks; drag to change state." : "Each approved idea is a user story with its own tasks. Click a card for its tasks; drag to change state. Desktop agents update cards live."}
        right={<><div className="relative"><Search className="absolute top-2.5 left-3 h-4 w-4 text-slate-500" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter work items" className="!pl-9 text-sm" /></div>
          <select value={area} onChange={(e) => setArea(e.target.value)} className="text-sm">{areas.map((a: any) => <option key={a}>{a}</option>)}</select></>} />
      <div className="grid gap-3 lg:grid-cols-4">
        {COLS.map((c) => {
          const items = shown.filter((t: any) => t.state === c.state);
          return (
            <div key={c.state} onDragOver={(e) => { e.preventDefault(); setOver(c.state); }} onDragLeave={() => setOver(null)}
              onDrop={() => { setOver(null); drag != null && move(drag, c.state); setDrag(null); }}
              className={clsx("panel min-h-[70vh] p-2.5 transition", over === c.state && "!border-hud/60 bg-hud/5")}>
              <div className="mb-2.5 flex items-center justify-between border-b-2 px-1 pb-2" style={{ borderColor: c.color }}>
                <div><div className="text-sm font-semibold text-white">{c.state}</div><div className="text-[10.5px] text-slate-500">{c.hint}</div></div>
                <span className="num rounded-md bg-ink-700 px-2 py-0.5 text-xs text-slate-300">{items.length}</span>
              </div>
              <div className="space-y-2">
                {items.map((t: any) => {
                  const P = PRI[t.priority];
                  return (
                    <div key={t.id} draggable onDragStart={() => setDrag(t.id)} onDragEnd={() => setDrag(null)} onClick={() => setOpenId(t.id)}
                      title="Click to see and edit its tasks"
                      className={clsx("cursor-grab rounded-lg border border-ink-700 bg-ink-850 p-2.5 shadow-sm transition hover:border-hud/40 active:cursor-grabbing", drag === t.id && "opacity-40")}
                      style={{ borderLeft: `3px solid ${c.color}` }}>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="num font-semibold text-hud">{t.key}</span>
                        <span className={clsx("flex items-center gap-0.5", P.c)} title={`Priority ${P.t}`}><P.I className="h-3.5 w-3.5" />{P.t}</span>
                      </div>
                      <Link href={`/ideas/${t.idea.id}`} onClick={(e) => e.stopPropagation()} className="mt-1 block text-[13.5px] leading-snug text-white hover:text-hud">{t.idea.title}</Link>
                      <div className="mt-1.5 flex flex-wrap gap-1">{t.tags.map((g: string) => <Badge key={g}>{g}</Badge>)}{t.idea.score != null && <Badge tone="hud">AI {t.idea.score}</Badge>}</div>
                      <div className="mt-2 flex items-center gap-2"><ListChecks className="h-3.5 w-3.5 shrink-0 text-slate-500" /><Progress value={t.progress} />
                        <span className="num shrink-0 text-[10px] text-slate-400">{t.tasks_done ?? 0}/{t.milestones} tasks</span></div>
                      {t.agent_state !== "idle" && <div className={clsx("mt-2 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px]", t.agent_state === "running" ? "bg-violet/10 text-violet" : t.agent_state === "failed" ? "bg-bad/10 text-bad" : "bg-ok/10 text-ok")}>
                        <Bot className={clsx("h-3.5 w-3.5", t.agent_state === "running" && "animate-pulse")} />Desktop agent: {t.agent_state}</div>}
                      {t.repo_path && <div className="mt-1 flex items-center gap-1 truncate text-[10px] text-slate-500"><FolderGit2 className="h-3 w-3" />{t.repo_path}</div>}
                      <div className="mt-2 flex items-center justify-between border-t border-ink-700 pt-1.5 text-[10.5px] text-slate-500">
                        <span className="flex items-center gap-1.5"><Avatar name={t.assignee?.name} size={18} />{t.assignee?.name || "Unassigned"}</span><span>{ago(t.updated_at)}</span>
                      </div>
                    </div>);
                })}
                {!items.length && <div className="rounded-lg border border-dashed border-ink-700 py-6 text-center text-[11px] text-slate-600">Drop here</div>}
              </div>
            </div>);
        })}
      </div>
      {openId != null && tickets.some((t: any) => t.id === openId) && <StoryTasks ticket={tickets.find((t: any) => t.id === openId)} onClose={() => setOpenId(null)} />}
      {user?.role !== "admin" && <p className="mt-3 text-[11px] text-slate-500">Only admins can move items to Closed. Assignees can move their own items.</p>}
    </div>
  );
}
