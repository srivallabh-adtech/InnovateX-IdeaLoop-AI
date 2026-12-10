"use client";
import { useQuery } from "@tanstack/react-query";
import { Sparkles, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import { Badge, Button, CheckedField, Field, Panel, Progress, Spinner } from "@/components/ui";
import { api, waitJob } from "@/lib/api";
import { cssVar, useTheme } from "@/lib/theme";
import { type Errors, serverErrors, useRules, validate } from "@/lib/validation";

const EDGE: Record<string, string> = { duplicate: "#f87171", complementary: "#34d399", shared_problem: "#fbbf24", dependency: "#a78bfa", conflict: "#fb7185", fusion: "#22d3ee" };
const DEPT = ["#22d3ee", "#a78bfa", "#34d399", "#fbbf24", "#f472b6", "#60a5fa", "#fb923c", "#4ade80"];

function GalaxyInner() {
  const params = useSearchParams();
  const router = useRouter();
  const { toast } = useApp();
  const theme = useTheme().resolved;
  const box = useRef<HTMLDivElement>(null);
  const cyRef = useRef<any>(null);
  const { data: g } = useQuery({ queryKey: ["graph"], queryFn: () => api("/graph") });
  const [sel, setSel] = useState<string[]>(params.get("fuse")?.split(",").filter(Boolean) || []);
  const [kinds, setKinds] = useState<Record<string, boolean>>(Object.fromEntries(Object.keys(EDGE).map((k) => [k, true])));
  const [job, setJob] = useState<any>(null);
  const [draft, setDraft] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const rules = useRules();
  const [srvErr, setSrvErr] = useState<Errors>({});
  const local: Errors = draft ? validate(rules, draft, ["title", "description", "expected_impact"]) : {};
  const err = (k: "title" | "description" | "expected_impact") => srvErr[k] || local[k];
  const edit = (k: string, v: string) => { setDraft({ ...draft, [k]: v }); setSrvErr({ ...srvErr, [k]: "" }); };

  useEffect(() => {
    if (!g || !box.current) return;
    let cy: any;
    (async () => {
      const cytoscape = (await import("cytoscape")).default;
      const depts = Array.from(new Set(g.nodes.map((n: any) => n.department)));
      cy = cytoscape({
        container: box.current,
        elements: [
          ...g.nodes.map((n: any) => ({ data: { id: n.id, label: `${n.id}\n${n.title.slice(0, 26)}`, size: 26 + (n.score ?? 40) * 0.45, color: DEPT[depts.indexOf(n.department) % DEPT.length], fusion: n.fusion ? 1 : 0 } })),
          ...g.edges.filter((e: any) => kinds[e.kind] !== false).map((e: any) => ({ data: { id: `e${e.id}`, source: e.source, target: e.target, kind: e.kind, color: EDGE[e.kind] || "#64748b", w: 1 + e.similarity * 4, linked: e.state === "linked" ? 1 : 0 } })),
        ],
        style: [
          { selector: "node", style: { width: "data(size)", height: "data(size)", "background-color": "data(color)", "background-opacity": 0.85, label: "data(label)", color: cssVar("--graph-label"), "font-size": 9, "text-wrap": "wrap", "text-valign": "bottom", "text-margin-y": 6, "border-width": 2, "border-color": "#03060c", "overlay-opacity": 0 } as any },
          { selector: "node[fusion = 1]", style: { shape: "star", "border-color": "#22d3ee", "border-width": 2 } as any },
          { selector: "node:selected", style: { "border-color": cssVar("--graph-selected"), "border-width": 3, "background-opacity": 1 } as any },
          { selector: "edge", style: { width: "data(w)", "line-color": "data(color)", opacity: 0.75, "curve-style": "bezier" } as any },
          { selector: "edge[linked = 1]", style: { "line-style": "solid", opacity: 1 } as any },
          { selector: "edge[linked = 0]", style: { "line-style": "dashed" } as any },
        ],
        layout: { name: "cose", animate: false, randomize: true, fit: true, padding: 50, nodeRepulsion: () => 400000, nodeOverlap: 40, idealEdgeLength: () => 120, componentSpacing: 160, gravity: 0.6, numIter: 1000 } as any,
        selectionType: "additive", minZoom: 0.4, maxZoom: 2.5,
      });
      sel.forEach((id) => cy.$id(id).select());
      cy.on("select unselect", "node", () => setSel(cy.$("node:selected").map((n: any) => n.id())));
      cy.on("dbltap", "node", (e: any) => router.push(`/ideas/${e.target.id()}`));
      cyRef.current = cy;
    })();
    return () => cy?.destroy();
  }, [g, JSON.stringify(kinds), theme]);   // redrawn when the theme changes: the canvas cannot read CSS variables

  const fuse = async () => {
    setBusy(true); setDraft(null);
    try {
      const j = await api("/fusions", { body: { idea_ids: sel } });
      const done = await waitJob(j.id, setJob);
      const dr = done.result.draft;
      setDraft({ ...dr, description: `${dr.description}\n\nMVP: ${dr.mvp_scope.join("; ")}\nPhases: ${dr.phases.map((p: any) => `${p.name} (${p.scope})`).join("; ")}\nRisks: ${dr.risks.join("; ")}\nSuccess metrics: ${dr.success_metrics.join("; ")}`, model: done.result.model });
    } catch (e: any) { toast({ title: "Fusion failed", body: e.message, tone: "bad" }); } finally { setBusy(false); setJob(null); }
  };
  const commit = async () => {
    if (Object.keys(local).length) return;
    try {
      const r = await api("/fusions/commit", { body: { sources: sel, title: draft.title, description: draft.description, expected_impact: draft.expected_impact, department: "Cross-functional" } });
      toast({ title: `Fusion draft ${r.id} created`, body: "Originals preserved · authors credited", tone: "ok" });
      router.push(`/ideas/${r.id}`);
    } catch (e: any) {
      const se = serverErrors(e);
      if (Object.keys(se).length) setSrvErr(se); else toast({ title: "Could not create the fusion", body: e.message, tone: "bad" });
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader title="Innovation Galaxy" sub="Ideas as a knowledge graph. Size = AI score, colour = department, edges = typed relationships. Click to select, double-click to open." />
      <div className="grid gap-4 xl:grid-cols-[1fr_400px]">
        <Panel title="Galaxy" corners right={<div className="flex flex-wrap gap-1">{Object.entries(EDGE).map(([k, c]) => (
          <button key={k} onClick={() => setKinds({ ...kinds, [k]: !kinds[k] })} className="flex items-center gap-1 rounded-md border border-ink-700 px-1.5 py-0.5 text-[10px] cursor-pointer" style={{ opacity: kinds[k] ? 1 : 0.35 }}>
            <span className="h-1.5 w-3 rounded" style={{ background: c }} />{k.replace("_", " ")}</button>))}</div>}>
          {!g ? <Spinner /> : <div ref={box} className="h-[68vh] w-full rounded-xl bg-[radial-gradient(circle_at_center,var(--graph-glow),transparent_70%)]" />}
        </Panel>
        <div className="space-y-4">
          <Panel title={<span className="flex items-center gap-2"><Sparkles className="h-3 w-3" />Fusion Lab</span>} corners>
            <p className="mb-2 text-xs text-slate-400">Select 2-5 complementary ideas. Nexus drafts one combined proposal; originals are never modified and every contributor is credited.</p>
            <div className="mb-3 flex min-h-8 flex-wrap gap-1.5">{sel.length ? sel.map((s) => <Badge key={s} tone="violet">{s}<X className="h-3 w-3 cursor-pointer" onClick={() => { cyRef.current?.$id(s).unselect(); setSel(sel.filter((x) => x !== s)); }} /></Badge>) : <span className="text-xs text-slate-600">Nothing selected</span>}</div>
            <Button className="w-full" disabled={sel.length < 2 || sel.length > 5} loading={busy} onClick={fuse}><Sparkles className="h-4 w-4" />Fuse {sel.length} ideas</Button>
            {job && <div className="mt-2"><div className="text-[11px] text-slate-400">{job.step}</div><Progress value={job.progress} className="mt-1" /></div>}
          </Panel>
          {draft && (
            <Panel title="Fusion draft · review before creating" right={<Badge tone="hud">{draft.model}</Badge>}>
              <div className="space-y-2.5">
                <CheckedField label="Name" required error={err("title")} count={(draft.title || "").trim().length} max={rules.title.max}><input className="w-full" value={draft.title} onChange={(e) => edit("title", e.target.value)} /></CheckedField>
                <CheckedField label="Combined proposal" required error={err("description")} count={(draft.description || "").trim().length} max={rules.description.max}><textarea rows={9} className="w-full text-[12.5px]" value={draft.description} onChange={(e) => edit("description", e.target.value)} /></CheckedField>
                <CheckedField label="Expected impact" error={err("expected_impact")} count={(draft.expected_impact || "").trim().length} max={rules.expected_impact.max}><textarea rows={2} className="w-full text-[12.5px]" value={draft.expected_impact} onChange={(e) => edit("expected_impact", e.target.value)} /></CheckedField>
                <div><div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Attribution</div>{draft.contributions.map((c: any) => <div key={c.idea_id} className="text-[12px] text-slate-300"><span className="text-violet">{c.idea_id}</span> · {c.contribution}</div>)}</div>
                <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setDraft(null)}>Discard</Button><Button variant="ok" disabled={!!Object.keys(local).length} onClick={commit}>Create linked draft</Button></div>
              </div>
            </Panel>)}
        </div>
      </div>
    </div>
  );
}

export default function Galaxy() { return <Suspense fallback={<Spinner />}><GalaxyInner /></Suspense>; }
