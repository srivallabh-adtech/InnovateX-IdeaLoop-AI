"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PageHeader } from "@/components/Shell";
import { ExecutionEditor } from "@/components/Execution";
import { Badge, Empty, Panel, Progress, Spinner, Stat, StatusPill } from "@/components/ui";
import { api, money } from "@/lib/api";

export default function Execution() {
  const qc = useQueryClient();
  const { data: ideas } = useQuery({ queryKey: ["ideas", "exec"], queryFn: () => api("/ideas?status=Approved,In Progress,Implemented") });
  const { data: d } = useQuery({ queryKey: ["dashboard"], queryFn: () => api("/dashboard") });
  const [sel, setSel] = useState<string | null>(null);
  const current = sel || ideas?.[0]?.id;
  const { data: idea, refetch } = useQuery({ queryKey: ["idea", current], queryFn: () => api(`/ideas/${current}`), enabled: !!current });
  if (!ideas || !d) return <Spinner />;
  const k = d.kpis;
  const chart = d.impact.map((m: any) => ({ name: `${m.idea_id}: ${m.name}`.slice(0, 30), planned: m.planned - m.baseline, realized: m.realized != null ? m.realized - m.baseline : null }));
  return (
    <div className="space-y-4">
      <PageHeader title="Execution + Impact" sub="Approved ideas in delivery: owners, milestones, and planned vs. realized outcomes. Modeled value (Digital Twin) is kept separate." />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="In delivery" value={ideas.length} tone="violet" />
        <Stat label="Milestones done" value={`${d.milestones.done}/${d.milestones.total}`} tone="ok" />
        <Stat label="Planned value" value={money(k.planned_value)} sub="from tracked metrics" />
        <Stat label="Realized value" value={money(k.realized_value)} tone="ok" sub="observed / simulated" />
        <Stat label="Modeled (twin)" value={money(k.modeled_annual_value)} tone="warn" sub="estimate, not realized" />
      </div>
      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <Panel title="Delivery portfolio">
          {!ideas.length ? <Empty>No approved ideas yet.</Empty> : ideas.map((i: any) => (
            <button key={i.id} onClick={() => setSel(i.id)} className={`mb-1.5 block w-full rounded-lg border p-2.5 text-left transition cursor-pointer ${current === i.id ? "border-hud/60 bg-hud/5" : "border-ink-700 hover:border-ink-600"}`}>
              <div className="flex items-center justify-between"><span className="num text-xs text-hud">{i.ticket?.key || i.id}</span><StatusPill status={i.status} /></div>
              <div className="mt-1 truncate text-sm text-white">{i.title}</div>
            </button>))}
        </Panel>
        <div className="space-y-4">
          {idea && <><div className="flex items-center gap-2"><Link href={`/ideas/${idea.id}`} className="text-lg font-semibold text-white hover:text-hud">{idea.id} · {idea.title}</Link>{idea.ticket?.agent_state === "running" && <Badge tone="violet">desktop agent running</Badge>}</div>
            <ExecutionEditor idea={idea} onChange={() => { refetch(); qc.invalidateQueries({ queryKey: ["dashboard"] }); }} /></>}
          <Panel title="Change vs baseline · planned vs realized (same unit & period)">
            {chart.length ? <ResponsiveContainer width="100%" height={260}>
              <BarChart data={chart} margin={{ left: -10 }}>
                <CartesianGrid stroke="var(--chart-grid)" vertical={false} /><XAxis dataKey="name" stroke="var(--chart-axis)" fontSize={10} /><YAxis stroke="var(--chart-axis)" fontSize={11} />
                <Tooltip contentStyle={{ background: "var(--chart-tip-bg)", border: "1px solid var(--chart-tip-border)", borderRadius: 10, fontSize: 12 }} /><Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="planned" fill="#22d3ee" radius={[4, 4, 0, 0]} /><Bar dataKey="realized" fill="#34d399" radius={[4, 4, 0, 0]} />
              </BarChart></ResponsiveContainer> : <Empty>Record planned and realized metrics to see the comparison.</Empty>}
          </Panel>
        </div>
      </div>
    </div>
  );
}
