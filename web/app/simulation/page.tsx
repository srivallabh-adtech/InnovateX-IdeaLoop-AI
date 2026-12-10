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
  { k: "adoption_rate", l: "Adoption rate", min: 0.05, max: 1, step: 0.05, pct: true },
  { k: "hourly_cost", l: "Loaded hourly cost ($)", min: 10, max: 150, step: 1 },
  { k: "implementation_cost", l: "Implementation cost ($)", min: 0, max: 200000, step: 500 },
  { k: "annual_run_cost", l: "Annual run cost ($)", min: 0, max: 50000, step: 250 },
];
// starting point when the admin types the numbers in themselves (no AI)
const BLANK = { employees_affected: 10, hours_saved_per_employee_week: 1, adoption_rate: 0.5, hourly_cost: 50,
                implementation_cost: 10000, annual_run_cost: 1000 };
const TT = { contentStyle: { background: "var(--chart-tip-bg)", border: "1px solid var(--chart-tip-border)", borderRadius: 10, fontSize: 12 } };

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
    try { const t = await api(`/ideas/${id}/twin/suggest`, { method: "POST" }); edit(t.assumptions); toast({ title: "AI proposed numbers (not saved)", body: t.assumptions.rationale, tone: "hud" }); }
    catch (e: any) { toast({ title: "AI could not propose numbers", body: e.message, tone: "bad" }); } finally { setProposing(false); }
  };
  // opens with the saved ROI, or empty: the AI is asked only when someone clicks Ask AI
  useEffect(() => { if (id) { setA(null); setOut(null); setDirty(false); api(`/ideas/${id}`).then((i) => { setCanSave(i.can?.twin === true); setA(i.twin?.assumptions || null); }); } }, [id]);
  useEffect(() => { if (a) { const t = setTimeout(() => api("/twin/compute", { body: a }).then(setOut), 120); return () => clearTimeout(t); } }, [JSON.stringify(a)]);

  const [canSave, setCanSave] = useState(false);
  const [dirty, setDirty] = useState(false);   // changed since it was loaded or saved
  const edit = (next: any) => { setA(next); setDirty(true); };
  const save = async () => {
    try { await api(`/ideas/${id}/twin`, { method: "PUT", body: a }); setDirty(false); toast({ title: "ROI saved to idea", body: "Shown on the idea page and in modeled-value totals", tone: "ok" }); }
    catch (e: any) { toast({ title: "Cannot save ROI", body: e.message, tone: "bad" }); }
  };
  if (!ideas) return <Spinner />;
  const sc = out?.scenarios;
  return (
    <div className="space-y-4">
      <PageHeader title="Innovation Digital Twin" sub="Pre-approval what-if model. Deterministic formulas, editable assumptions. Modeled value is never shown as realized impact."
        right={<><select value={id} onChange={(e) => setId(e.target.value)} className="max-w-80 text-sm">{ideas.map((i: any) => <option key={i.id} value={i.id}>{i.id} · {i.title}</option>)}</select><Button variant="ghost" loading={proposing} onClick={propose} disabled={!id}>Ask AI</Button>{dirty && canSave && <Badge tone="warn">not saved</Badge>}<Button onClick={save} disabled={!a || !canSave} title={canSave ? "" : "Only an admin can save the ROI"}><Save className="h-4 w-4" />Save to idea</Button></>} />
      {!canSave && <div className="text-xs text-slate-500">Only an admin can save the ROI. You can still try numbers here; they are not stored.</div>}
      {!a && !proposing ? <Panel><div className="space-y-3 py-8 text-center text-sm text-slate-400">
        <div>No ROI set for this idea yet.</div>
        <div className="flex justify-center gap-2"><Button onClick={() => edit({ ...BLANK })}>Enter the numbers</Button><Button variant="ghost" onClick={propose}>Ask AI for a first guess</Button></div>
        <div className="text-[11px] text-slate-500">Ask AI only fills in suggested numbers; check them before saving.</div></div></Panel> :
       !a || !out ? <Spinner /> : (
        <div className="grid gap-4 xl:grid-cols-[360px_1fr]">
          <Panel title="Assumptions" corners>
            <div className="space-y-4">
              {a.rationale && <div className="rounded-lg border border-hud/20 bg-hud/5 p-2 text-[11.5px] leading-snug text-slate-300">{a.rationale}</div>}
              {SLIDERS.map((s) => (
                <div key={s.k}>
                  <div className="flex items-center justify-between gap-2 text-xs"><span className="text-slate-400">{s.l}</span>
                    {s.pct
                      ? <span className="num text-hud"><input type="number" min={0} max={100} step={1} value={Math.round(a[s.k] * 100)} onChange={(e) => edit({ ...a, [s.k]: Math.min(100, Math.max(0, +e.target.value)) / 100 })} className="num w-16 px-1 py-0.5 text-right text-xs" /> %</span>
                      : <input type="number" min={0} step={s.step} value={a[s.k]} onChange={(e) => edit({ ...a, [s.k]: Math.max(0, +e.target.value) })} className="num w-28 px-1 py-0.5 text-right text-xs text-hud" />}</div>
                  <input type="range" min={s.min} max={Math.max(s.max, +a[s.k] || 0)} step={s.step} value={a[s.k]} onChange={(e) => edit({ ...a, [s.k]: +e.target.value })} className="mt-1 w-full" />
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
                    <CartesianGrid stroke="var(--chart-grid)" vertical={false} /><XAxis dataKey="k" stroke="var(--chart-axis)" fontSize={11} /><YAxis stroke="var(--chart-axis)" fontSize={11} tickFormatter={(v) => `$${Math.round(v / 1000)}k`} />
                    <Tooltip {...TT} formatter={(v: any) => money(v)} /><Bar dataKey="value" name="gross value" fill="#22d3ee" radius={[4, 4, 0, 0]} /><Bar dataKey="net" name="net value" fill="#34d399" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </Panel>
              <Panel title="Cumulative cash position · expected, 24 months">
                <ResponsiveContainer width="100%" height={240}>
                  <AreaChart data={out.cashflow} margin={{ left: 10 }}>
                    <defs><linearGradient id="cf" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#22d3ee" stopOpacity={0.45} /><stop offset="100%" stopColor="#22d3ee" stopOpacity={0} /></linearGradient></defs>
                    <CartesianGrid stroke="var(--chart-grid)" vertical={false} /><XAxis dataKey="month" stroke="var(--chart-axis)" fontSize={11} /><YAxis stroke="var(--chart-axis)" fontSize={11} tickFormatter={(v) => `$${Math.round(v / 1000)}k`} />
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
