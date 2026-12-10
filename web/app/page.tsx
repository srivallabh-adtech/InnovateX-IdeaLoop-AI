"use client";
import { useQuery } from "@tanstack/react-query";
import { Bot, CheckCircle2, CircleDollarSign, Cpu, GitMerge, Hourglass, Lightbulb, Rocket, Send, Sparkles, TrendingUp, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import { Badge, Button, Empty, Panel, ScoreRing, Spinner, Stat, StatusPill } from "@/components/ui";
import { ago, api, money } from "@/lib/api";

const TT = { contentStyle: { background: "var(--chart-tip-bg)", border: "1px solid var(--chart-tip-border)", borderRadius: 10, fontSize: 12 }, labelStyle: { color: "var(--chart-label)" }, cursor: { fill: "#22d3ee0d" } };
const AX = { stroke: "var(--chart-axis)", fontSize: 11, tickLine: false, axisLine: false } as const;
const PIE = ["#38bdf8", "#22d3ee", "#fbbf24", "#64748b", "#f87171", "#34d399", "#a78bfa", "#6ee7b7", "#94a3b8"];
const KIND_ICON: Record<string, any> = { ai: Cpu, status: CheckCircle2, ticket: Rocket, overlap: GitMerge, fusion: Sparkles, agent: Bot, submission: Lightbulb };

function Clock() {
  const [t, setT] = useState<Date | null>(null);
  useEffect(() => { setT(new Date()); const i = setInterval(() => setT(new Date()), 1000); return () => clearInterval(i); }, []);
  return <div className="num text-right"><div className="text-xl text-hud glow-text">{t?.toLocaleTimeString([], { hour12: false })}</div><div className="text-[11px] text-slate-500">{t?.toDateString()}</div></div>;
}

function AskNexus() {
  const { user } = useApp();
  const [q, setQ] = useState("");
  const [a, setA] = useState<{ answer: string; model: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (user?.role === "employee") return null;
  const ask = async (question = q) => {
    if (!question.trim()) return;
    setBusy(true); setA(null);
    try { setA(await api("/ask", { body: { question } })); } catch (e: any) { setA({ answer: e.message, model: "error" }); } finally { setBusy(false); }
  };
  return (
    <Panel title={<span className="flex items-center gap-2"><Sparkles className="h-3 w-3" />Ask Nexus</span>} corners>
      <form onSubmit={(e) => { e.preventDefault(); ask(); }} className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Which approved idea has the best ROI? What's blocking the pipeline?" className="flex-1 text-sm" />
        <Button loading={busy}><Send className="h-3.5 w-3.5" />Ask</Button>
      </form>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {["Summarize the pipeline for leadership", "Which ideas overlap?", "What should I approve next and why?"].map((s) => (
          <button key={s} onClick={() => { setQ(s); ask(s); }} className="rounded-full border border-ink-600 px-2.5 py-0.5 text-[11px] text-slate-400 hover:border-hud/50 hover:text-hud cursor-pointer">{s}</button>))}
      </div>
      {a && <div className="mt-3 rounded-lg border border-hud/20 bg-hud/5 p-3 text-sm leading-relaxed text-slate-200">{a.answer}<div className="mt-1 text-[10px] text-slate-500">via {a.model}</div></div>}
    </Panel>
  );
}

export default function CommandCenter() {
  const { user, live } = useApp();
  const { data: d, isLoading } = useQuery({ queryKey: ["dashboard"], queryFn: () => api("/dashboard"), refetchInterval: 15000 });
  if (isLoading || !d) return <Spinner label="Booting command center..." />;
  const k = d.kpis;
  const runningJobs = Object.values(live.jobs).filter((j: any) => j.status === "running" || j.status === "queued") as any[];
  const impactChart = d.impact.map((m: any) => ({ name: `${m.idea_id} · ${m.name}`.slice(0, 28), baseline: m.baseline, planned: m.planned, realized: m.realized }));

  return (
    <div className="space-y-4">
      <PageHeader title="Command Center" sub={`Welcome, ${user?.name}. Live innovation telemetry across every department.`} right={<Clock />} />

      {/* Hidden for now: Modeled value and Realized value (not yet reliable enough to present).
          To bring them back, uncomment the two tiles below and set the grid back to md:grid-cols-4 xl:grid-cols-8. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Ideas" value={k.total_ideas} sub={`${k.evaluated} AI-evaluated`} icon={<Lightbulb className="h-4 w-4" />} />
        <Stat label="Avg AI score" value={k.avg_score ?? "-"} sub="weighted 0-100" icon={<Cpu className="h-4 w-4" />} />
        <Stat label="Awaiting review" value={k.awaiting_review} tone="warn" sub="submitted + in review" icon={<Hourglass className="h-4 w-4" />} />
        <Stat label="Approved" value={k.approved} tone="ok" sub={`${k.approval_rate}% approval rate`} icon={<CheckCircle2 className="h-4 w-4" />} />
        <Stat label="In execution" value={k.in_progress} tone="violet" sub={`${k.open_tickets} open tickets`} icon={<Rocket className="h-4 w-4" />} />
        <Stat label="Overlaps" value={k.overlaps_found} tone="warn" sub="duplicates / links" icon={<GitMerge className="h-4 w-4" />} />
        {/* <Stat label="Modeled value" value={money(k.modeled_annual_value)} tone="hud" sub="approved · modeled/yr" icon={<TrendingUp className="h-4 w-4" />} /> */}
        {/* <Stat label="Realized value" value={money(k.realized_value)} tone="ok" sub={`plan ${money(k.planned_value)}`} icon={<CircleDollarSign className="h-4 w-4" />} /> */}
      </div>

      <div className="grid gap-4 xl:grid-cols-[320px_1fr_1fr]">
        <Panel title="Innovation health" corners>
          <div className="flex flex-col items-center py-2">
            <div className="relative">
              <svg width="190" height="190" className="absolute inset-0 spin-slow"><circle cx="95" cy="95" r="90" fill="none" stroke="var(--color-hud)" strokeOpacity=".25" strokeDasharray="2 8" /></svg>
              <div className="p-[15px]"><ScoreRing value={k.innovation_health} size={160} stroke={10} label="health index" /></div>
            </div>
            <div className="mt-3 grid w-full grid-cols-2 gap-2 text-center text-[11px]">
              <div className="rounded-lg border border-ink-700 p-2"><div className="num text-base text-white">{money(k.pipeline_modeled_value)}</div><div className="text-slate-500">pipeline modeled/yr</div></div>
              <div className="rounded-lg border border-ink-700 p-2"><div className="num text-base text-white">{k.avg_ai_latency_ms ? `${(k.avg_ai_latency_ms / 1000).toFixed(1)}s` : "instant"}</div><div className="text-slate-500">avg AI analysis</div></div>
            </div>
            <div className="mt-3 w-full space-y-1.5 text-[11px]">
              <div className="flex justify-between"><span className="text-slate-500">AI mode</span><span className="text-slate-300">{d.ai.mode}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Model</span><span className="text-slate-300">{d.ai.generation_model ?? "starting"}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">AI queue</span><span className="text-slate-300">{runningJobs.length || d.jobs.queued} active · {d.jobs.failed} failed</span></div>
            </div>
          </div>
        </Panel>

        <Panel title="Pipeline funnel">
          <ResponsiveContainer width="100%" height={250}>
            <BarChart data={d.funnel} layout="vertical" margin={{ left: 20, right: 20 }}>
              <XAxis type="number" {...AX} allowDecimals={false} /><YAxis type="category" dataKey="stage" {...AX} width={90} />
              <Tooltip {...TT} />
              <Bar dataKey="count" radius={[0, 6, 6, 0]} barSize={22}>
                {d.funnel.map((_: any, i: number) => <Cell key={i} fill={["#38bdf8", "#22d3ee", "#34d399", "#a78bfa", "#6ee7b7"][i]} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Submission + decision velocity · 14 days">
          <ResponsiveContainer width="100%" height={250}>
            <AreaChart data={d.timeline} margin={{ left: -20, right: 10 }}>
              <defs>
                <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#22d3ee" stopOpacity={0.5} /><stop offset="100%" stopColor="#22d3ee" stopOpacity={0} /></linearGradient>
                <linearGradient id="g2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#a78bfa" stopOpacity={0.5} /><stop offset="100%" stopColor="#a78bfa" stopOpacity={0} /></linearGradient>
              </defs>
              <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
              <XAxis dataKey="date" {...AX} tickFormatter={(x) => x.slice(5)} /><YAxis {...AX} allowDecimals={false} />
              <Tooltip {...TT} /><Legend wrapperStyle={{ fontSize: 11 }} />
              <Area type="monotone" dataKey="submitted" stroke="#22d3ee" fill="url(#g1)" strokeWidth={2} />
              <Area type="monotone" dataKey="decisions" stroke="#a78bfa" fill="url(#g2)" strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </Panel>
      </div>

      {/* Impact panel hidden for now: to bring it back, uncomment it below and set this grid back to xl:grid-cols-3. */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Departments · ideas & avg score">
          <ResponsiveContainer width="100%" height={230}>
            <BarChart data={d.departments} margin={{ left: -20 }}>
              <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
              <XAxis dataKey="department" {...AX} /><YAxis yAxisId="s" {...AX} domain={[0, 100]} /><YAxis yAxisId="n" orientation="right" {...AX} allowDecimals={false} />
              <Tooltip {...TT} /><Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar yAxisId="n" dataKey="ideas" fill="#22d3ee" radius={[4, 4, 0, 0]} barSize={14} />
              <Bar yAxisId="s" dataKey="avg_score" name="avg score" fill="#a78bfa" radius={[4, 4, 0, 0]} barSize={14} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
        <Panel title="Status distribution">
          <ResponsiveContainer width="100%" height={230}>
            <PieChart>
              <Pie data={d.by_status.filter((x: any) => x.count)} dataKey="count" nameKey="status" innerRadius={55} outerRadius={85} paddingAngle={3} stroke="none">
                {d.by_status.filter((x: any) => x.count).map((x: any) => <Cell key={x.status} fill={PIE[["Submitted", "Under Review", "Needs Revision", "Parked", "Rejected", "Approved", "In Progress", "Implemented", "Draft"].indexOf(x.status)]} />)}
              </Pie>
              <Tooltip {...TT} /><Legend wrapperStyle={{ fontSize: 11 }} layout="vertical" align="right" verticalAlign="middle" />
            </PieChart>
          </ResponsiveContainer>
        </Panel>
        {/* <Panel title="Impact · planned vs realized" right={<Badge tone="warn">simulated observations labelled</Badge>}>
          {impactChart.length ? (
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={impactChart} margin={{ left: -20 }}>
                <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="name" {...AX} tick={{ fontSize: 9 }} /><YAxis {...AX} />
                <Tooltip {...TT} /><Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="baseline" fill="#475569" radius={[4, 4, 0, 0]} />
                <Bar dataKey="planned" fill="#22d3ee" radius={[4, 4, 0, 0]} />
                <Bar dataKey="realized" fill="#34d399" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : <Empty>No impact metrics yet. Approve an idea and record planned values in Execution.</Empty>}
        </Panel> */}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
        <div className="space-y-4">
          <AskNexus />
          <Panel title="Top-ranked ideas" right={<Link href="/ideas" className="text-xs text-hud hover:underline">all ideas →</Link>}>
            <div className="divide-y divide-ink-700">
              {d.leaderboard.map((i: any, n: number) => (
                <Link key={i.id} href={`/ideas/${i.id}`} className="flex items-center gap-3 py-2.5 hover:bg-hud/5 -mx-2 px-2 rounded-lg">
                  <span className="num w-5 text-xs text-slate-500">#{n + 1}</span>
                  <ScoreRing value={i.score} size={38} stroke={4} />
                  <div className="min-w-0 flex-1"><div className="truncate text-sm text-white">{i.title}</div><div className="text-[11px] text-slate-500">{i.id} · {i.department} · AI: {i.recommendation}</div></div>
                  <StatusPill status={i.status} />
                </Link>
              ))}
            </div>
          </Panel>
        </div>
        <Panel title={<span className="flex items-center gap-2"><Zap className="h-3 w-3" />Live activity stream</span>} right={<span className="flex items-center gap-1.5 text-[11px] text-ok"><span className="pulse-dot h-1.5 w-1.5 rounded-full bg-ok" />LIVE</span>}>
          {runningJobs.slice(0, 3).map((j) => (
            <div key={j.id} className="mb-2 rounded-lg border border-hud/30 bg-hud/5 p-2.5">
              <div className="flex justify-between text-xs"><span className="text-hud">AI · {j.kind} {j.idea_id}</span><span className="num text-slate-400">{j.progress}%</span></div>
              <div className="mt-1 text-[11px] text-slate-400">{j.step}</div>
              <div className="mt-1.5 h-1 overflow-hidden rounded bg-ink-700"><div className="h-full bg-hud transition-all" style={{ width: `${j.progress}%` }} /></div>
            </div>
          ))}
          <div className="max-h-[480px] space-y-0.5 overflow-auto pr-1">
            {d.activity.map((a: any) => {
              const I = KIND_ICON[a.kind] || Zap;
              return (
                <div key={a.id} className="flex gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-ink-800/60">
                  <I className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hud/80" />
                  <div className="min-w-0 flex-1 text-[12.5px] leading-snug text-slate-300">
                    {a.idea_id ? <Link href={`/ideas/${a.idea_id}`} className="hover:text-hud">{a.text}</Link> : a.text}
                    <div className="text-[10px] text-slate-500">{a.actor} · {ago(a.created_at)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
      </div>
    </div>
  );
}
