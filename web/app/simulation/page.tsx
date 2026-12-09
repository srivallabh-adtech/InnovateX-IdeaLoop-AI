"use client";
import { useQuery } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import { Badge, Button, Panel, Spinner } from "@/components/ui";
import { api, money } from "@/lib/api";

const SLIDERS = [
  { k: "employees_affected", l: "Employees affected", min: 1, max: 500, step: 1 },
  { k: "hours_saved_per_employee_week", l: "Hours saved / employee / week", min: 0, max: 10, step: 0.05 },
  { k: "adoption_rate", l: "Adoption rate", min: 0.05, max: 1, step: 0.05, fmt: (v: number) => `${Math.round(v * 100)}%` },
  { k: "hourly_cost", l: "Loaded hourly cost ($)", min: 10, max: 150, step: 1 },
  { k: "implementation_cost", l: "Implementation cost ($)", min: 0, max: 200000, step: 500 },
  { k: "annual_run_cost", l: "Annual run cost ($)", min: 0, max: 50000, step: 250 },
];
const TT = { contentStyle: { background: "#070c16", border: "1px solid #22d3ee44", borderRadius: 10, fontSize: 12 } };

function SimInner() {
  const params = useSearchParams();
  const { toast } = useApp();
  const { data: ideas } = useQuery({ queryKey: ["ideas", "all"], queryFn: () => api("/ideas") });
  const [id, setId] = useState<string>(params.get("idea") || "");
  const [a, setA] = useState<any>(null);
  const [out, setOut] = useState<any>(null);

  useEffect(() => { if (!id && ideas?.length) setId(ideas[ideas.length - 1].id); }, [ideas]);
  const [proposing, setProposing] = useState(false);
  const propose = async () => {
    setProposing(true);
    try { const t = await api(`/ideas/${id}/twin/suggest`, { method: "POST" }); setA(t.assumptions); toast({ title: "AI proposed assumptions", body: t.assumptions.rationale, tone: "hud" }); }
    catch (e: any) { toast({ title: "AI could not propose assumptions", body: e.message, tone: "bad" }); } finally { setProposing(false); }
  };
  useEffect(() => { if (id) { setA(null); setOut(null); api(`/ideas/${id}`).then((i) => { setCanSave(i.can?.twin !== false); i.twin?.assumptions ? setA(i.twin.assumptions) : propose(); }); } }, [id]);
  useEffect(() => { if (a) { const t = setTimeout(() => api("/twin/compute", { body: a }).then(setOut), 120); return () => clearTimeout(t); } }, [JSON.stringify(a)]);

  const [canSave, setCanSave] = useState(true);
  const save = async () => {
    try { await api(`/ideas/${id}/twin`, { method: "PUT", body: a }); toast({ title: "Twin saved to idea", body: "Used in modeled-value rollups only", tone: "ok" }); }
    catch (e: any) { toast({ title: "Cannot save twin", body: e.message, tone: "bad" }); }
  };
  if (!ideas) return <Spinner />;
  const sc = out?.scenarios;
  return (
    <div className="space-y-4">
      <PageHeader title="Innovation Digital Twin" sub="Pre-approval what-if model. Deterministic formulas, editable assumptions. Modeled value is never shown as realized impact."
        right={<><select value={id} onChange={(e) => setId(e.target.value)} className="max-w-80 text-sm">{ideas.map((i: any) => <option key={i.id} value={i.id}>{i.id} · {i.title}</option>)}</select><Button variant="ghost" loading={proposing} onClick={propose} disabled={!id}>Ask AI</Button><Button onClick={save} disabled={!a || !canSave} title={canSave ? "" : "Only the author, a reviewer or an admin can save the twin"}><Save className="h-4 w-4" />Save to idea</Button></>} />
      {!a && !proposing ? <Panel><div className="py-8 text-center text-sm text-slate-400">No assumptions yet. Click <b className="text-hud">Ask AI</b> to have the model propose them from the idea, then fine-tune with the sliders.</div></Panel> :
       !a || !out ? <Spinner /> : (
        <div className="grid gap-4 xl:grid-cols-[360px_1fr]">
          <Panel title="Assumptions" corners>
            <div className="space-y-4">
              {a.rationale && <div className="rounded-lg border border-hud/20 bg-hud/5 p-2 text-[11.5px] leading-snug text-slate-300">{a.rationale}</div>}
              {SLIDERS.map((s) => (
                <div key={s.k}>
                  <div className="flex justify-between text-xs"><span className="text-slate-400">{s.l}</span><span className="num text-hud">{s.fmt ? s.fmt(a[s.k]) : (+a[s.k]).toLocaleString()}</span></div>
                  <input type="range" min={s.min} max={s.max} step={s.step} value={a[s.k]} onChange={(e) => setA({ ...a, [s.k]: +e.target.value })} className="mt-1 w-full" />
                </div>))}
              <div className="rounded-lg border border-warn/30 bg-warn/5 p-2 text-[11px] text-warn">{out.disclaimer}</div>
            </div>
          </Panel>
          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3">
              {(["conservative", "expected", "optimistic"] as const).map((k) => (
                <div key={k} className={`panel p-4 ${k === "expected" ? "panel-corners !border-hud/40" : ""}`}>
                  <div className="flex items-center justify-between"><span className="hud-title">{k}</span><Badge>{Math.round(sc[k].adoption * 100)}% adoption</Badge></div>
                  <div className="num mt-2 text-2xl font-semibold text-white glow-text">{money(sc[k].annual_net)}<span className="text-xs text-slate-500"> /yr net</span></div>
                  <div className="mt-2 grid grid-cols-3 gap-1 text-center text-[11px]">
                    <div><div className="num text-slate-200">{sc[k].annual_hours.toLocaleString()}</div><div className="text-slate-500">hours</div></div>
                    <div><div className={`num ${sc[k].roi_pct >= 0 ? "text-ok" : "text-bad"}`}>{sc[k].roi_pct}%</div><div className="text-slate-500">ROI yr1</div></div>
                    <div><div className="num text-slate-200">{sc[k].payback_months ?? "n/a"}</div><div className="text-slate-500">payback mo</div></div>
                  </div>
                </div>))}
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="Scenario comparison · annual">
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={(["conservative", "expected", "optimistic"] as const).map((k) => ({ k, value: sc[k].annual_value, net: sc[k].annual_net }))} margin={{ left: 10 }}>
                    <CartesianGrid stroke="#16223a" vertical={false} /><XAxis dataKey="k" stroke="#475569" fontSize={11} /><YAxis stroke="#475569" fontSize={11} tickFormatter={(v) => `$${Math.round(v / 1000)}k`} />
                    <Tooltip {...TT} formatter={(v: any) => money(v)} /><Bar dataKey="value" name="gross value" fill="#22d3ee" radius={[4, 4, 0, 0]} /><Bar dataKey="net" name="net value" fill="#34d399" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </Panel>
              <Panel title="Cumulative cash position · expected, 24 months">
                <ResponsiveContainer width="100%" height={240}>
                  <AreaChart data={out.cashflow} margin={{ left: 10 }}>
                    <defs><linearGradient id="cf" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#22d3ee" stopOpacity={0.45} /><stop offset="100%" stopColor="#22d3ee" stopOpacity={0} /></linearGradient></defs>
                    <CartesianGrid stroke="#16223a" vertical={false} /><XAxis dataKey="month" stroke="#475569" fontSize={11} /><YAxis stroke="#475569" fontSize={11} tickFormatter={(v) => `$${Math.round(v / 1000)}k`} />
                    <ReferenceLine y={0} stroke="#fbbf24" strokeDasharray="4 4" /><Tooltip {...TT} formatter={(v: any) => money(v)} />
                    <Area dataKey="cumulative" stroke="#22d3ee" fill="url(#cf)" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </Panel>
            </div>
            <Panel title="Formulas (transparent)">
              <div className="grid gap-1 text-[12px] text-slate-400 md:grid-cols-2">
                <code>annual hours = employees × hrs/week × {a.working_weeks || 46} weeks × adoption</code>
                <code>annual value = annual hours × hourly cost</code>
                <code>net = annual value − run cost</code>
                <code>ROI = (net − build cost) ÷ build cost</code>
              </div>
            </Panel>
          </div>
        </div>)}
    </div>
  );
}

export default function Simulation() { return <Suspense fallback={<Spinner />}><SimInner /></Suspense>; }
