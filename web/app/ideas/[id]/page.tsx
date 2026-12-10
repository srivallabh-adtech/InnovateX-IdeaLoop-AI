"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Bot, Brain, Check, CheckCircle2, ChevronLeft, CircleDot, FlaskConical, GitMerge, Landmark, Link2, MessageSquare, PauseCircle, RefreshCw, Send, ShieldAlert, Sparkles, Wand2, X, XCircle } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PolarAngleAxis, PolarGrid, Radar, RadarChart, ResponsiveContainer } from "recharts";
import { serverErrors, useRules, validate, type Errors } from "@/lib/validation";
import { useApp } from "@/app/providers";
import { Avatar, Badge, Button, CheckedField, Empty, Field, Panel, Progress, ScoreRing, Spinner, StatusPill, scoreTone } from "@/components/ui";
import { ago, api, money } from "@/lib/api";
import { ExecutionEditor } from "@/components/Execution";

const KIND_TONE: Record<string, any> = { duplicate: "bad", complementary: "ok", shared_problem: "warn", dependency: "violet", conflict: "bad", fusion: "hud" };
const STANCE: Record<string, string> = { support: "text-ok", conditional: "text-warn", oppose: "text-bad" };

function Evaluation({ ev }: { ev: any }) {
  const radar = ev.scores.map((s: any) => ({ k: s.label.replace(" ", "\n"), v: s.score }));
  return (
    <Panel title={<span className="flex items-center gap-2"><Brain className="h-3 w-3" />M1 · AI evaluation</span>} corners
      right={<>{ev.stale && <Badge tone="warn">older revision r{ev.revision}</Badge>}<Badge tone="hud">{ev.model}</Badge><Badge>confidence {Math.round(ev.confidence * 100)}%</Badge></>}>
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <div>
          <div className="flex items-center gap-4">
            <ScoreRing value={ev.weighted_total} size={92} stroke={8} label="weighted" />
            <div><div className="text-[11px] uppercase tracking-wider text-slate-500">AI recommendation</div>
              <div className="text-lg font-semibold capitalize" style={{ color: scoreTone(ev.weighted_total) }}>{ev.recommendation}</div>
              <div className="text-[10px] text-slate-500">advisory only · humans decide</div></div>
          </div>
          <ResponsiveContainer width="100%" height={190}>
            <RadarChart data={radar} outerRadius={62}>
              <PolarGrid stroke="var(--color-ink-600)" /><PolarAngleAxis dataKey="k" tick={{ fill: "var(--chart-label)", fontSize: 9 }} />
              <Radar dataKey="v" stroke="#22d3ee" fill="#22d3ee" fillOpacity={0.25} />
            </RadarChart>
          </ResponsiveContainer>
        </div>
        <div className="space-y-2.5">
          <p className="text-sm text-slate-300">{ev.summary}</p>
          {ev.scores.map((s: any) => (
            <div key={s.key} className="rounded-lg border border-ink-700 bg-ink-900/50 p-2.5">
              <div className="flex items-center justify-between text-sm">
                <span className="text-white">{s.label} <span className="text-[10px] text-slate-500">· weight {Math.round(s.weight * 100)}%</span></span>
                <span className="num font-semibold" style={{ color: scoreTone(s.score * 10) }}>{s.score}/10</span>
              </div>
              <div className="mt-1.5 h-1 overflow-hidden rounded bg-ink-700"><div className="h-full rounded" style={{ width: `${s.score * 10}%`, background: scoreTone(s.score * 10) }} /></div>
              <p className="mt-1.5 text-[12.5px] leading-snug text-slate-400">{s.rationale}</p>
            </div>))}
          {ev.flags?.length > 0 && <div className="space-y-1">{ev.flags.map((f: string, i: number) => <div key={i} className="flex gap-1.5 text-[11.5px] text-warn"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{f}</div>)}</div>}
        </div>
      </div>
    </Panel>
  );
}

function Boardroom({ b }: { b: any }) {
  const P = [{ k: "architect", t: "Enterprise architect", I: Landmark }, { k: "business", t: "Business owner", I: Sparkles }, { k: "risk", t: "Risk & security", I: ShieldAlert }];
  return (
    <Panel title="AI Boardroom · three expert perspectives">
      <div className="grid gap-3 md:grid-cols-3">
        {P.map(({ k, t, I }) => (
          <div key={k} className="rounded-xl border border-ink-700 bg-ink-900/50 p-3">
            <div className="flex items-center justify-between"><span className="flex items-center gap-1.5 text-sm text-white"><I className="h-3.5 w-3.5 text-hud" />{t}</span>
              <span className={`text-xs font-semibold capitalize ${STANCE[b[k]?.stance?.toLowerCase()] || "text-slate-400"}`}>{b[k]?.stance}</span></div>
            <ul className="mt-2 space-y-1 text-[12.5px] text-slate-400">{b[k]?.points?.map((p: string, i: number) => <li key={i} className="flex gap-1.5"><CircleDot className="mt-1 h-2.5 w-2.5 shrink-0 text-hud/60" />{p}</li>)}</ul>
          </div>))}
      </div>
      <div className="mt-3 grid gap-3 text-[12.5px] md:grid-cols-4">
        {[["Agreements", b.agreements, "text-ok"], ["Disagreements", b.disagreements, "text-warn"], ["Approval conditions", b.approval_conditions, "text-hud"], ["Evidence gaps", b.evidence_gaps, "text-bad"]].map(([t, xs, c]: any) => (
          <div key={t}><div className={`mb-1 text-[11px] uppercase tracking-wider ${c}`}>{t}</div>{xs?.length ? xs.map((x: string, i: number) => <div key={i} className="text-slate-400">· {x}</div>) : <div className="text-slate-600">none</div>}</div>))}
      </div>
    </Panel>
  );
}

function Studio({ idea, canEdit, onSaved }: { idea: any; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useApp();
  const s = idea.suggestions?.data;
  const [draft, setDraft] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const rules = useRules();
  const [srvErr, setSrvErr] = useState<Errors>({});
  useEffect(() => { if (s) setDraft({ title: s.suggested_title, description: s.refined_description, expected_impact: s.refined_expected_impact }); }, [idea.suggestions?.revision, idea.id]);
  if (!s) return <Panel title="M3 · Idea Studio"><Empty>Suggestions appear after AI analysis.</Empty></Panel>;
  const mvp = s.mvp_scope?.length ? `\n\nMVP: ${s.mvp_scope.join("; ")}.` : "";
  const local: Errors = draft ? validate(rules, { ...draft, description: (draft.description || "") + mvp }, ["title", "description", "expected_impact"]) : {};
  const err = (k: "title" | "description" | "expected_impact") => srvErr[k] || local[k];
  const edit = (k: string, v: string) => { setDraft({ ...draft, [k]: v }); setSrvErr({ ...srvErr, [k]: "" }); };
  const save = async () => {
    if (Object.keys(local).length) return;
    setBusy(true);
    try { await api(`/ideas/${idea.id}/apply-suggestions`, { method: "POST", body: { ...draft, description: draft.description + mvp, note: "Accepted AI suggestions (edited)" } }); toast({ title: "Revision saved", body: "Original kept in history · re-analysis queued", tone: "ok" }); onSaved(); }
    catch (e: any) {
      const se = serverErrors(e);
      if (Object.keys(se).length) setSrvErr(se); else toast({ title: "Could not save", body: e.message, tone: "bad" });
    } finally { setBusy(false); }
  };
  return (
    <Panel title={<span className="flex items-center gap-2"><Wand2 className="h-3 w-3" />M3 · Idea Studio · AI improvement suggestions</span>} right={<>{idea.suggestions.stale && <Badge tone="warn">for older revision</Badge>}<Badge tone="hud">{idea.suggestions.model}</Badge></>}>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3 text-[12.5px]">
          <div><div className="mb-1 text-[11px] uppercase tracking-wider text-hud">MVP scope</div>{s.mvp_scope.map((x: string, i: number) => <div key={i} className="flex gap-1.5 text-slate-300"><Check className="mt-0.5 h-3 w-3 shrink-0 text-ok" />{x}</div>)}
            {s.out_of_scope?.map((x: string, i: number) => <div key={i} className="flex gap-1.5 text-slate-500"><X className="mt-0.5 h-3 w-3 shrink-0" />{x}</div>)}</div>
          <div><div className="mb-1 text-[11px] uppercase tracking-wider text-warn">Risks → mitigations</div>{s.risks.map((r: any, i: number) => <div key={i} className="text-slate-300">· {r.risk} <span className="text-slate-500">→ {r.mitigation}</span></div>)}</div>
          <div><div className="mb-1 text-[11px] uppercase tracking-wider text-violet">Edge cases</div>{s.edge_cases.map((x: string, i: number) => <div key={i} className="text-slate-400">· {x}</div>)}</div>
          <div><div className="mb-1 text-[11px] uppercase tracking-wider text-ok">Success metrics</div>
            <table className="w-full"><tbody>{s.success_metrics.map((m: any, i: number) => <tr key={i} className="border-t border-ink-700"><td className="py-1 text-slate-300">{m.metric}</td><td className="text-slate-500">{m.baseline} → <span className="text-ok">{m.target}</span> {m.unit}</td><td className="text-slate-500">{m.period}</td></tr>)}</tbody></table></div>
          {s.next_steps?.length > 0 && <div><div className="mb-1 text-[11px] uppercase tracking-wider text-slate-400">Next steps</div>{s.next_steps.map((x: string, i: number) => <div key={i} className="text-slate-400">{i + 1}. {x}</div>)}</div>}
          {s.clarifying_questions?.length > 0 && <div className="rounded-lg border border-warn/30 bg-warn/5 p-2"><div className="mb-1 text-[11px] uppercase tracking-wider text-warn">Questions for the author</div>{s.clarifying_questions.map((x: string, i: number) => <div key={i} className="text-slate-300">? {x}</div>)}</div>}
        </div>
        <div className="space-y-2.5 rounded-xl border border-hud/20 bg-hud/5 p-3">
          <div className="hud-title">Refined proposal · edit, then accept</div>
          {draft && <>
            <CheckedField label="Suggested title" required error={err("title")} count={(draft.title || "").trim().length} max={rules.title.max}><input className="w-full" value={draft.title} maxLength={rules.title.max} disabled={!canEdit} onChange={(e) => edit("title", e.target.value)} /></CheckedField>
            <CheckedField label="Refined description" required error={err("description")} count={((draft.description || "") + mvp).trim().length} max={rules.description.max} hint={mvp ? "The MVP scope is added at the end when you accept." : undefined}><textarea rows={6} className="w-full text-[13px]" value={draft.description} disabled={!canEdit} onChange={(e) => edit("description", e.target.value)} /></CheckedField>
            <CheckedField label="Measurable impact" error={err("expected_impact")} count={(draft.expected_impact || "").trim().length} max={rules.expected_impact.max}><textarea rows={2} className="w-full text-[13px]" value={draft.expected_impact} maxLength={rules.expected_impact.max} disabled={!canEdit} onChange={(e) => edit("expected_impact", e.target.value)} /></CheckedField>
          </>}
          {canEdit ? <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => setDraft({ title: idea.title, description: idea.description, expected_impact: idea.expected_impact })}>Decline / reset</Button><Button size="sm" loading={busy} disabled={!!Object.keys(local).length} onClick={save}><Check className="h-3.5 w-3.5" />Accept as new revision</Button></div>
            : <div className="text-[11px] text-slate-500">Only the author can accept suggestions while the idea is open for revision.</div>}
        </div>
      </div>
    </Panel>
  );
}

function Related({ idea, onChange }: { idea: any; onChange: () => void }) {
  const router = useRouter();
  const { toast } = useApp();
  const set = async (rid: number, state: string) => { try { await api(`/relationships/${rid}`, { body: { state } }); onChange(); } catch (e: any) { toast({ title: "Cannot change link", body: e.message, tone: "bad" }); } };
  const fuseIds = [idea.id, ...idea.related.filter((r: any) => r.kind !== "fusion").map((r: any) => r.id)].slice(0, 4);
  return (
    <Panel title={<span className="flex items-center gap-2"><GitMerge className="h-3 w-3" />M2 · Overlap & relationships</span>}>
      {!idea.related.length ? <Empty>No meaningful overlap with existing ideas.</Empty> : (
        <div className="space-y-2">
          {idea.related.map((r: any) => (
            <div key={r.rel_id} className="rounded-lg border border-ink-700 bg-ink-900/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <Link href={`/ideas/${r.id}`} className="truncate text-sm text-white hover:text-hud">{r.id} · {r.title}</Link>
                <Badge tone={KIND_TONE[r.kind] || "slate"}>{r.kind.replace("_", " ")}</Badge>
              </div>
              <p className="mt-1 text-[12px] text-slate-400">{r.explanation}</p>
              <div className="mt-1.5 flex items-center justify-between">
                <span className="text-[10px] text-slate-500">semantic similarity {r.similarity.toFixed(2)} (not a probability)</span>
                {r.kind !== "fusion" && idea.can?.link !== false && <div className="flex gap-1">
                  {r.state === "linked" ? <Badge tone="ok"><Link2 className="h-3 w-3" />linked</Badge> : <Button size="sm" variant="ghost" onClick={() => set(r.rel_id, "linked")}><Link2 className="h-3 w-3" />Link</Button>}
                  <Button size="sm" variant="ghost" onClick={() => set(r.rel_id, "dismissed")}>Dismiss</Button>
                </div>}
              </div>
            </div>))}
          {fuseIds.length >= 2 && <Button className="w-full" variant="subtle" onClick={() => router.push(`/galaxy?fuse=${fuseIds.join(",")}`)}><Sparkles className="h-4 w-4 text-violet" />Open in Fusion Lab ({fuseIds.join(" + ")})</Button>}
        </div>)}
    </Panel>
  );
}

function Decision({ idea, onDone }: { idea: any; onDone: () => void }) {
  const { user, toast } = useApp();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (status: string) => {
    setBusy(status);
    try { await api(`/ideas/${idea.id}/decision`, { body: { status, reason } }); toast({ title: `${idea.id} → ${status}`, tone: status === "Approved" ? "ok" : "hud" }); setReason(""); onDone(); }
    catch (e: any) { toast({ title: "Not allowed", body: e.message, tone: "bad" }); } finally { setBusy(null); }
  };
  if (user?.role === "employee") return null;
  const al: string[] = idea.allowed_transitions;
  const B = [
    { s: "Under Review", I: Brain, v: "ghost" }, { s: "Needs Revision", I: RefreshCw, v: "ghost" }, { s: "Parked", I: PauseCircle, v: "ghost" },
    { s: "Rejected", I: XCircle, v: "danger", admin: true }, { s: "Approved", I: CheckCircle2, v: "ok", admin: true },
  ].filter((b) => al.includes(b.s));
  if (!B.length) return null;
  return (
    <Panel title="M4 · Decision" corners>
      <textarea rows={2} className="w-full text-sm" placeholder="Decision reason (required for revise / park / reject)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {B.map((b) => <Button key={b.s} size="sm" variant={b.v as any} loading={busy === b.s} disabled={b.admin && user?.role !== "admin"} title={b.admin && user?.role !== "admin" ? "Admin only" : ""} onClick={() => act(b.s)}><b.I className="h-3.5 w-3.5" />{b.s === "Approved" ? "Final approve" : b.s}</Button>)}
      </div>
      {user?.role !== "admin" && al.includes("Approved") && <div className="mt-2 text-[11px] text-slate-500">Final approval and rejection are admin-only. Add your recommendation as a comment.</div>}
    </Panel>
  );
}

function Comments({ idea, onDone }: { idea: any; onDone: () => void }) {
  const [body, setBody] = useState("");
  const send = async () => { if (!body.trim()) return; await api(`/ideas/${idea.id}/comments`, { body: { body } }); setBody(""); onDone(); };
  return (
    <Panel title={<span className="flex items-center gap-2"><MessageSquare className="h-3 w-3" />Discussion</span>}>
      <div className="max-h-96 space-y-2 overflow-auto pr-1">
        {idea.comments.length === 0 && <div className="text-xs text-slate-500">No comments yet.</div>}
        {idea.comments.map((c: any) => (
          <div key={c.id} className={`rounded-lg border p-2.5 ${c.kind === "decision" ? "border-hud/30 bg-hud/5" : c.kind === "agent" ? "border-violet/30 bg-violet/5" : "border-ink-700 bg-ink-900/50"}`}>
            <div className="flex items-center gap-2 text-[11px]">{c.kind === "agent" ? <Bot className="h-4 w-4 text-violet" /> : <Avatar name={c.author?.name} size={20} />}<span className="text-slate-300">{c.author?.name}{c.kind === "agent" && "'s agent"}</span><span className="text-slate-500">· {c.author?.role} · {ago(c.created_at)}</span></div>
            <div className="mt-1 whitespace-pre-wrap text-[13px] text-slate-200">{c.body}</div>
          </div>))}
      </div>
      <div className="mt-2 flex gap-2"><input value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => e.key === "Enter" && send()} placeholder="Add feedback or reply..." className="flex-1 text-sm" /><Button size="sm" onClick={send}><Send className="h-3.5 w-3.5" /></Button></div>
    </Panel>
  );
}

export default function IdeaPage() {
  const { id } = useParams<{ id: string }>();
  const { user, live, toast } = useApp();
  const qc = useQueryClient();
  const { data: idea, refetch } = useQuery({ queryKey: ["idea", id], queryFn: () => api(`/ideas/${id}`) });
  if (!idea) return <Spinner label="Loading idea..." />;
  const job = Object.values(live.jobs).filter((j: any) => j.idea_id === idea.id && ["queued", "running"].includes(j.status)).pop() as any;
  const isAuthor = idea.author?.id === user?.id;
  const canEdit = (isAuthor || user?.role === "admin") && ["Draft", "Needs Revision", "Submitted", "Under Review"].includes(idea.status);
  const refresh = () => { refetch(); qc.invalidateQueries(); };
  const reanalyze = async () => { await api(`/ideas/${idea.id}/analyze`, { method: "POST" }); toast({ title: "Re-analysis queued", tone: "hud" }); refresh(); };
  const submit = async () => { try { await api(`/ideas/${idea.id}/submit`, { method: "POST" }); refresh(); } catch (e: any) { toast({ title: "Cannot submit", body: e.message, tone: "bad" }); } };
  const approved = ["Approved", "In Progress", "Implemented"].includes(idea.status);
  const twinExp = idea.twin?.scenarios?.expected;

  return (
    <div className="space-y-4">
      <Link href="/ideas" className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-hud"><ChevronLeft className="h-3 w-3" />Idea Explorer</Link>
      <div className="panel panel-corners flex flex-wrap items-center gap-5 p-5">
        <ScoreRing value={idea.evaluation?.weighted_total} size={86} stroke={8} label="AI score" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500"><span className="num text-hud">{idea.id}</span>· r{idea.revision} · {idea.department} · via {idea.source}
            {idea.ticket && <Link href="/board" className="text-ok hover:underline">· {idea.ticket.key} ({idea.ticket.state})</Link>}</div>
          <h1 className="mt-1 text-2xl font-semibold text-white">{idea.title}</h1>
          <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-400"><Avatar name={idea.author?.name} size={20} />{idea.author?.name} · {ago(idea.created_at)}</div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <StatusPill status={idea.status} className="!text-sm !px-3 !py-1" />
          <div className="flex gap-1.5">
            {isAuthor && ["Draft", "Needs Revision"].includes(idea.status) && <Button size="sm" onClick={submit}><Send className="h-3.5 w-3.5" />{idea.status === "Draft" ? "Submit" : "Resubmit"}</Button>}
            {idea.can?.analyze !== false && <Button size="sm" variant="ghost" onClick={reanalyze}><RefreshCw className="h-3.5 w-3.5" />{idea.evaluation ? "Re-analyze" : "Analyze"}</Button>}
          </div>
        </div>
      </div>

      {(job || ["queued", "running"].includes(idea.ai_status)) && (
        <div className="panel border-hud/40 p-3">
          <div className="flex justify-between text-sm"><span className="flex items-center gap-2 text-hud"><Brain className="h-4 w-4 animate-pulse" />{job?.step || "AI analysis queued..."}</span><span className="num text-slate-400">{job?.progress ?? 0}%</span></div>
          <Progress value={job?.progress ?? 3} className="mt-2" />
        </div>)}

      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <Panel title="Submission">
            <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-slate-200">{idea.description}</p>
            <div className="mt-3 rounded-lg border border-ink-700 bg-ink-900/50 p-2.5 text-sm"><span className="text-[11px] uppercase tracking-wider text-slate-500">Expected impact · </span><span className="text-slate-200">{idea.expected_impact || "-"}</span></div>
            {idea.fusion_sources?.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-400"><Sparkles className="h-3.5 w-3.5 text-violet" />Fused from {idea.fusion_sources.map((s: string) => <Link key={s} href={`/ideas/${s}`} className="text-violet hover:underline">{s}</Link>)}</div>}
          </Panel>
          {idea.evaluation ? <Evaluation ev={idea.evaluation} /> : <Panel title="M1 · AI evaluation"><Empty>{idea.status === "Draft" && ["idle", "stale"].includes(idea.ai_status) ? "Not analysed yet: drafts are analysed when they are submitted. Click Analyze for feedback now."
            : ["idle", "stale", "failed"].includes(idea.ai_status) ? "Not analysed yet. Click Analyze to run it." : "Waiting for AI analysis."}</Empty></Panel>}
          {idea.evaluation?.boardroom && <Boardroom b={idea.evaluation.boardroom} />}
          <Studio idea={idea} canEdit={canEdit} onSaved={refresh} />
          {approved && <ExecutionEditor idea={idea} onChange={refresh} />}
        </div>
        <div className="space-y-4">
          <Decision idea={idea} onDone={refresh} />
          <Related idea={idea} onChange={refresh} />
          <Panel title={<span className="flex items-center gap-2"><FlaskConical className="h-3 w-3" />Digital twin · modeled</span>} right={<Link href={`/simulation?idea=${idea.id}`} className="text-xs text-hud hover:underline">open →</Link>}>
            {twinExp ? <div className="grid grid-cols-3 gap-2 text-center">
              <div><div className="num text-lg text-white">{money(twinExp.annual_net)}</div><div className="text-[10px] text-slate-500">net / yr</div></div>
              <div><div className="num text-lg text-white">{twinExp.roi_pct}%</div><div className="text-[10px] text-slate-500">ROI yr1</div></div>
              <div><div className="num text-lg text-white">{twinExp.payback_months ?? "-"}</div><div className="text-[10px] text-slate-500">payback mo</div></div>
              <div className="col-span-3 text-[10px] text-slate-500">{idea.twin.disclaimer}</div></div>
              : <Empty>No ROI set yet.{" "}{idea.can?.twin
                  ? <Link href={`/simulation?idea=${idea.id}`} className="text-hud hover:underline">Set it →</Link>
                  : "An admin sets it."}</Empty>}
          </Panel>
          <Comments idea={idea} onDone={refresh} />
          <Panel title="Status history & revisions">
            <div className="space-y-2 border-l border-ink-600 pl-3">
              {idea.history.map((h: any, i: number) => (
                <div key={i} className="relative text-[12px]"><span className="absolute -left-[17px] top-1 h-2 w-2 rounded-full bg-hud" />
                  <div className="text-slate-300">{h.from} → <span className="text-white">{h.to}</span></div>
                  <div className="text-[10.5px] text-slate-500">{h.actor?.name} · {ago(h.at)}{h.reason && ` · ${h.reason}`}</div></div>))}
            </div>
            <div className="mt-3 space-y-1">{idea.revisions.map((r: any) => <div key={r.number} className="text-[11.5px] text-slate-400"><span className="num text-hud">r{r.number}</span> · {r.note} · {ago(r.created_at)}</div>)}</div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
