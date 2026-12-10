"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, FileSpreadsheet, GitMerge, Mic, Plus, Search, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import { Avatar, Badge, Button, CheckedField, Empty, Field, Modal, Panel, ScoreRing, Spinner, StatusPill } from "@/components/ui";
import { ago, api, session } from "@/lib/api";
import { type Errors, type IdeaField, serverErrors, useRules, validate } from "@/lib/validation";

const STATUSES = ["All", "Submitted", "Under Review", "Needs Revision", "Approved", "In Progress", "Implemented", "Parked", "Rejected", "Draft"];
const SRC_ICON: Record<string, any> = { excel: FileSpreadsheet, voice: Mic, fusion: GitMerge };

function NewIdea({ onDone }: { onDone: (id: string) => void }) {
  const { user, toast } = useApp();
  const [f, setF] = useState<Record<IdeaField, string>>({ title: "", department: user?.department || "", description: "", expected_impact: "" });
  const [preview, setPreview] = useState<any>(null);
  const [score, setScore] = useState<any>(null);
  const [scoring, setScoring] = useState(false);
  const [aiErr, setAiErr] = useState("");
  const [busy, setBusy] = useState(false);
  const rules = useRules();
  const [touched, setTouched] = useState<Set<IdeaField>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [srvErr, setSrvErr] = useState<Errors>({});
  const local = validate(rules, f, ["title", "department", "description", "expected_impact"]);
  const err = (k: IdeaField) => srvErr[k] || (showAll || touched.has(k) ? local[k] : "");
  const set = (k: IdeaField, v: string) => { setF({ ...f, [k]: v }); setSrvErr({ ...srvErr, [k]: "" }); };
  const touch = (k: IdeaField) => () => f[k].trim() && setTouched(new Set(touched).add(k));
  const props = (k: IdeaField) => ({ value: f[k], maxLength: rules[k].max, onChange: (e: any) => set(k, e.target.value), onBlur: touch(k), "aria-invalid": !!err(k) });
  useEffect(() => {
    const t = setTimeout(async () => {
      if ((f.title + f.description).length < 15) return setPreview(null);
      try { setPreview(await api("/similar/preview", { body: f })); setAiErr(""); } catch (e: any) { setAiErr(e.message); }
    }, 450);
    // AI first-pass score once typing pauses (a full model call, so it waits longer)
    const t2 = setTimeout(async () => {
      if (f.description.split(/\s+/).length < 6) return setScore(null);
      setScoring(true);
      try { setScore(await api("/score/preview", { body: f })); setAiErr(""); } catch (e: any) { setAiErr(e.message); } finally { setScoring(false); }
    }, 1500);
    return () => { clearTimeout(t); clearTimeout(t2); };
  }, [f.title, f.description, f.expected_impact]);
  const submit = async (submitNow: boolean) => {
    setShowAll(true);
    const first = (Object.keys(local) as IdeaField[])[0];
    if (first) return document.getElementById(`new-${first}`)?.focus();
    setBusy(true);
    try {
      const r = await api("/ideas", { body: { ...f, department: f.department.trim() || user?.department || "General", submit: submitNow, source: "web" } });
      toast({ title: `${r.idea.id} ${submitNow ? "submitted" : "saved as draft"}`,
        body: r.job ? "AI analysis queued" : submitNow ? "Analysis is set to manual: click Analyze on the idea to run it" : "Not analysed until it is submitted (or click Analyze on the idea)", tone: "ok" });
      onDone(r.idea.id);
    } catch (e: any) {
      const se = serverErrors(e);
      if (Object.keys(se).length) setSrvErr(se); else toast({ title: "Could not create idea", body: e.message, tone: "bad" });
    } finally { setBusy(false); }
  };
  const len = (k: IdeaField) => f[k].trim().length;
  return (
    <div className="grid gap-5 md:grid-cols-[1fr_260px]">
      <div className="space-y-3">
        <CheckedField label="Title" required error={err("title")} count={len("title")} max={rules.title.max}><input id="new-title" className="w-full" {...props("title")} placeholder="Short, specific name" /></CheckedField>
        <CheckedField label="Department" error={err("department")} count={len("department")} max={rules.department.max} hint="Empty = your own department"><input id="new-department" className="w-full" {...props("department")} /></CheckedField>
        <CheckedField label="Description" required error={err("description")} count={len("description")} max={rules.description.max} hint="What problem, for whom, and what you'd build."><textarea id="new-description" rows={5} className="w-full" {...props("description")} /></CheckedField>
        <CheckedField label="Expected impact" error={err("expected_impact")} count={len("expected_impact")} max={rules.expected_impact.max} hint="Quantify if you can: hours, %, cost, incidents."><input id="new-expected_impact" className="w-full" {...props("expected_impact")} /></CheckedField>
        <div className="flex justify-end gap-2 pt-1">
          <span className="mr-auto self-center text-[11px] text-slate-500"><span className="text-bad">*</span> required</span>
          <Button variant="ghost" loading={busy} onClick={() => submit(false)}>Save draft</Button>
          <Button loading={busy} onClick={() => submit(true)}>Submit + analyze</Button>
        </div>
      </div>
      <div className="space-y-3">
        <div className="rounded-xl border border-ink-700 bg-ink-900/60 p-3 text-center">
          <div className="hud-title mb-2">Live pre-score</div>
          {scoring ? <div className="flex h-[84px] items-center justify-center"><Spinner /></div> : <ScoreRing value={score?.quick_score ?? null} size={84} />}
          <div className="mt-1 text-[11px] text-slate-500">{score?.model ? `AI first pass · ${score.model}` : "AI first pass after you pause typing"} · full evaluation on submit</div>
          {score?.vague && <Badge tone="warn" className="mt-2"><AlertTriangle className="h-3 w-3" />too vague: add detail</Badge>}
          {score?.tip && <div className="mt-2 text-left text-[11px] leading-snug text-slate-300">{score.tip}</div>}
          {aiErr && <div className="mt-2 text-left text-[11px] leading-snug text-bad">{aiErr}</div>}
        </div>
        <div className="rounded-xl border border-ink-700 bg-ink-900/60 p-3">
          <div className="hud-title mb-2">Similar existing ideas</div>
          {!preview?.matches?.length ? <div className="text-xs text-slate-500">No overlap detected yet.</div> :
            preview.matches.map((m: any) => (
              <a key={m.id} href={`/ideas/${m.id}`} target="_blank" className="mb-1.5 block rounded-lg border border-warn/30 bg-warn/5 p-2 hover:border-warn/60">
                <div className="flex justify-between text-xs"><span className="text-warn">{m.id}</span><span className="num text-slate-400">{Math.round(m.similarity * 100)}% similar</span></div>
                <div className="truncate text-[12px] text-white">{m.title}</div>
              </a>))}
        </div>
      </div>
    </div>
  );
}

function ExcelImport({ onDone }: { onDone: () => void }) {
  const { toast } = useApp();
  const [res, setRes] = useState<any | null>(null);
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [fileErr, setFileErr] = useState("");
  const [drag, setDrag] = useState(false);
  const [keep, setKeep] = useState<Record<number, boolean>>({});
  const limits = useQuery({ queryKey: ["rules"], queryFn: () => api("/rules"), staleTime: Infinity, retry: false }).data?.import;
  const maxRows = limits?.max_rows ?? 50, maxMb = Math.round((limits?.max_bytes ?? 5 * 1024 * 1024) / 1048576);
  const rows: any[] = res?.rows ?? [];
  const chosen = rows.filter((r, i) => r.valid && keep[i]).length;

  const upload = async (f: File) => {
    setFileErr("");
    if (!/\.(xlsx|xlsm|csv)$/i.test(f.name)) return setFileErr(/\.xls$/i.test(f.name) ? "Old .xls files are not supported. In Excel use File > Save As > Excel Workbook (.xlsx)." : "Choose an .xlsx or .csv file.");
    if (f.size === 0) return setFileErr("The file is empty.");
    if (f.size > maxMb * 1048576) return setFileErr(`The file is ${(f.size / 1048576).toFixed(1)} MB; the limit is ${maxMb} MB.`);
    setBusy(true); setFile(f.name);
    const fd = new FormData(); fd.append("file", f);
    try { const r = await api("/import/excel", { form: fd }); setRes(r); setKeep(Object.fromEntries(r.rows.map((x: any, i: number) => [i, x.valid]))); }
    catch (e: any) { setFileErr(e.message); } finally { setBusy(false); }
  };
  const template = async () => {
    // check the session first, so an expired one goes to sign-in instead of downloading an error page
    try { await api("/me"); } catch (e: any) { return toast({ title: "Could not get the template", body: e.message, tone: "bad" }); }
    // a plain form post: the browser saves the file itself (no script download that browsers may block),
    // and the token travels in the body, never in the address
    const form = Object.assign(document.createElement("form"), { method: "POST", action: "/api/import/template" });
    form.appendChild(Object.assign(document.createElement("input"), { type: "hidden", name: "token", value: session.token || "" }));
    document.body.appendChild(form); form.submit(); form.remove();
    toast({ title: "Template downloading", body: "nexus-idea-template.xlsx: fill the 'Ideas' sheet (Excel checks each cell), then upload it here.", tone: "ok" });
  };
  const commit = async () => {
    const sel = rows.filter((r, i) => r.valid && keep[i]).map(({ title, department, description, expected_impact }) => ({ title, department, description, expected_impact, submit: true }));
    if (!sel.length) return toast({ title: "Nothing selected", body: "Tick at least one valid row.", tone: "warn" });
    setBusy(true);
    try {
      const r = await api("/import/commit", { body: { rows: sel } });
      toast({ title: `Imported ${r.created.length} ideas`, body: "AI analysis queued for each", tone: "ok" });
      onDone();
    } catch (e: any) { toast({ title: "Import failed", body: e.message, tone: "bad" }); } finally { setBusy(false); }
  };

  if (!res) return (
    <div className="space-y-3">
      <label onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) upload(f); }}
        className={`flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed p-10 text-center transition ${drag ? "border-hud bg-hud/5" : fileErr ? "border-bad/50" : "border-hud/30 hover:border-hud/60"}`}>
        {busy ? <div className="space-y-1"><Spinner label={`Checking ${file}...`} /><div className="text-[11px] text-slate-500">Every row is checked, then the AI looks for duplicates of existing ideas (up to a minute).</div></div> : <>
          <Upload className="h-8 w-8 text-hud" />
          <div className="text-sm text-white">Drop an .xlsx or .csv here, or click to choose</div>
          <div className="text-xs text-slate-500">Title and Description required; Department and Expected impact optional. Any column order, header in the first 10 rows. Up to {maxRows} ideas, {maxMb} MB.</div>
        </>}
        <input type="file" accept=".xlsx,.xlsm,.csv" className="hidden" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
      </label>
      {fileErr && <div role="alert" className="flex items-start gap-2 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{fileErr}</div>}
      <div className="flex items-center justify-between gap-3 rounded-lg border border-ink-700 bg-ink-900/60 px-3 py-2.5">
        <div className="text-xs text-slate-400"><span className="text-white">No file yet?</span> The template checks every rule in Excel while you type: length limits, a department list and a hint on each cell.</div>
        <Button variant="ghost" size="sm" onClick={template}><Download className="h-3.5 w-3.5" />Download template</Button>
      </div>
    </div>
  );
  return (
    <div>
      <div className={`mb-3 text-sm ${res.valid < res.count ? "text-warn" : "text-slate-400"}`}>
        <span className="text-white">{file}</span>: {res.valid} of {res.count} rows can be imported.
        {res.valid < res.count ? " Rows with problems can't be ticked: fix them in the file and upload it again." : " Possible duplicates are flagged before anything is created."}
      </div>
      <div className="max-h-96 space-y-1.5 overflow-auto pr-1">
        {rows.map((r, i) => (
          <label key={i} className={`flex items-start gap-3 rounded-lg border p-2.5 ${r.valid ? "border-ink-700" : "border-bad/40 bg-bad/5"}`}>
            <input type="checkbox" checked={r.valid && !!keep[i]} disabled={!r.valid} onChange={(e) => setKeep({ ...keep, [i]: e.target.checked })} className="mt-1" />
            <span className="num mt-0.5 w-12 shrink-0 text-[11px] text-slate-500">Row {r.row}</span>
            <div className="min-w-0 flex-1">
              <div className="text-sm text-white">{r.title || <em className="text-slate-500">no title</em>} {r.department && <span className="text-xs text-slate-500">· {r.department}</span>}</div>
              <div className="truncate text-xs text-slate-400">{r.description}</div>
              {!r.valid && <ul className="mt-1 space-y-0.5 text-[11.5px] text-bad">{r.errors.map((e: string, k: number) => <li key={k}>· {e}</li>)}</ul>}
              {r.possible_duplicate && <Badge tone="warn" className="mt-1"><GitMerge className="h-3 w-3" />overlaps {r.possible_duplicate.id} ({r.possible_duplicate.band})</Badge>}
              {r.possible_duplicate?.explanation && <div className="mt-1 text-[10.5px] leading-snug text-slate-400">{r.possible_duplicate.explanation}</div>}
            </div>
          </label>))}
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" className="mr-auto" onClick={template}><Download className="h-3.5 w-3.5" />Template</Button>
        <Button variant="ghost" onClick={() => { setRes(null); setFileErr(""); }}>Choose another file</Button>
        <Button loading={busy} disabled={!chosen} onClick={commit}>Import {chosen} idea{chosen === 1 ? "" : "s"}</Button>
      </div>
    </div>
  );
}

export default function Ideas() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("All");
  const [mine, setMine] = useState(false);
  const [modal, setModal] = useState<"new" | "import" | null>(null);
  const router = useRouter();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["ideas", q, status, mine],
    queryFn: () => api(`/ideas?${new URLSearchParams({ ...(q && { q }), ...(status !== "All" && { status }), ...(mine && { mine: "true" }) })}`),
  });
  return (
    <div>
      <PageHeader title="Idea Explorer" sub="Every submission, its AI score and where it is in the loop."
        right={<><Button variant="ghost" onClick={() => setModal("import")}><FileSpreadsheet className="h-4 w-4" />Import Excel</Button><Button onClick={() => setModal("new")}><Plus className="h-4 w-4" />New idea</Button></>} />
      <Panel>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-56"><Search className="absolute top-2.5 left-3 h-4 w-4 text-slate-500" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ideas, IDs..." className="w-full !pl-9" /></div>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
          <label className="flex items-center gap-1.5 text-sm text-slate-400"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />Mine</label>
        </div>
        {isLoading ? <Spinner /> : !data?.length ? <Empty>No ideas match.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-slate-500"><th className="py-2 font-medium">Score</th><th className="font-medium">Idea</th><th className="font-medium">Dept</th><th className="font-medium">Author</th><th className="font-medium">Status</th><th className="font-medium">AI</th><th className="font-medium">Updated</th></tr></thead>
            <tbody className="divide-y divide-ink-700">
              {data.map((i: any) => {
                const S = SRC_ICON[i.source];
                return (
                  <tr key={i.id} onClick={() => router.push(`/ideas/${i.id}`)} className="cursor-pointer hover:bg-hud/5">
                    <td className="py-2.5 pr-3"><ScoreRing value={i.score} size={40} stroke={4} /></td>
                    <td className="pr-3"><div className="flex items-center gap-1.5 text-white">{S && <S className="h-3.5 w-3.5 text-violet" />}{i.title}</div><div className="text-[11px] text-slate-500">{i.id} · r{i.revision}{i.ticket && <span className="ml-1 text-ok">· {i.ticket.key}</span>}</div></td>
                    <td className="text-slate-400">{i.department}</td>
                    <td><div className="flex items-center gap-2 text-slate-300"><Avatar name={i.author?.name} size={22} /><span className="text-xs">{i.author?.name}</span></div></td>
                    <td><StatusPill status={i.status} /></td>
                    <td>{i.ai_status === "ready" ? <Badge tone={i.recommendation === "approve" ? "ok" : i.recommendation === "revise" ? "warn" : "slate"}>{i.recommendation}</Badge> : <Badge tone="hud">{i.ai_status === "idle" ? "not analysed" : i.ai_status}</Badge>}</td>
                    <td className="text-xs text-slate-500">{ago(i.updated_at)}</td>
                  </tr>);
              })}
            </tbody>
          </table>)}
      </Panel>
      <Modal open={modal === "new"} onClose={() => setModal(null)} title="Submit an idea" wide><NewIdea onDone={(id) => { setModal(null); router.push(`/ideas/${id}`); }} /></Modal>
      <Modal open={modal === "import"} onClose={() => setModal(null)} title="Bulk import from Excel" wide><ExcelImport onDone={() => { setModal(null); qc.invalidateQueries(); }} /></Modal>
    </div>
  );
}
