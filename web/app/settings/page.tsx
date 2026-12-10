"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { CheckCircle2, PlugZap, Save, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import { Badge, Button, Empty, Field, Panel, Spinner } from "@/components/ui";
import { api } from "@/lib/api";

type Preset = { id: string; label: string; base_url: string; key: boolean | "optional"; services: string[]; examples: Record<string, string> };
type Saved = { provider: string; base_url: string; model: string; has_key: boolean; key_hint: string; key_unreadable: boolean };
type Settings = { services: Record<string, Saved>; presets: Preset[]; local_available: boolean; local_reason?: string; hosted?: boolean };
type TestResult = { ok: boolean; detail: string; models: string[] };
type Service = { id: string; title: string; sends: string; desc: string };

const SERVICES: Service[] = [
  { id: "chat", title: "Text model", sends: "idea text is sent",
    desc: "Scores ideas, judges duplicates, writes suggestions and fusions, structures voice ideas, answers Ask AI and runs the server-side coding agent." },
  { id: "embed", title: "Embeddings", sends: "idea text is sent",
    desc: "Turns each idea into numbers to find similar ideas. After a change, existing ideas are embedded again the next time they are checked." },
  { id: "speech", title: "Speech-to-text", sends: "voice recordings are sent",
    desc: "Turns voice recordings from the desktop app into text." },
];

function ServiceCard({ svc, saved, settings }: { svc: Service; saved: Saved; settings: Settings }) {
  const { toast } = useApp();
  const qc = useQueryClient();
  const [provider, setProvider] = useState(saved.provider);
  const [baseUrl, setBaseUrl] = useState(saved.base_url);
  const [model, setModel] = useState(saved.model);
  const [key, setKey] = useState("");
  const [test, setTest] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState<"" | "test" | "save">("");
  useEffect(() => { setProvider(saved.provider); setBaseUrl(saved.base_url); setModel(saved.model); setKey(""); },
    [saved.provider, saved.base_url, saved.model]);

  const label = (id: string) => settings.presets.find((p) => p.id === id)?.label || id;
  const preset = settings.presets.find((p) => p.id === provider)!;
  const choices = settings.presets.filter((p) => p.services.includes(svc.id));
  // a saved key is reused only for the same provider and address (the server enforces this too)
  const keepsKey = saved.has_key && saved.provider === provider && saved.base_url === baseUrl;

  const pick = (id: string) => {
    const p = settings.presets.find((x) => x.id === id)!;
    const back = id === saved.provider;
    setProvider(id); setBaseUrl(back ? saved.base_url : p.base_url); setModel(back ? saved.model : ""); setKey(""); setTest(null);
  };
  const payload = () => ({ provider, base_url: baseUrl, model, api_key: key.trim() || null });
  const runTest = async () => {
    setBusy("test");
    try { setTest(await api("/admin/ai-settings/test", { body: { service: svc.id, ...payload() } })); }
    catch (e: any) { setTest({ ok: false, detail: e.message, models: [] }); }
    finally { setBusy(""); }
  };
  const save = async () => {
    setBusy("save");
    try {
      await api("/admin/ai-settings", { method: "PUT", body: { [svc.id]: payload() } });
      setKey("");
      toast({ title: `${svc.title} saved`, body: `Now using ${label(provider)}${model ? ` · ${model}` : ""}`, tone: "ok" });
      qc.invalidateQueries();
    } catch (e: any) { toast({ title: `${svc.title} not saved`, body: e.message, tone: "bad" }); }
    finally { setBusy(""); }
  };

  return (
    <Panel title={svc.title} corners className="min-w-0">
      <p className="mb-2 text-xs text-slate-400">{svc.desc}</p>
      <div className="mb-3">
        <Badge tone={saved.provider === "local" ? "slate" : "hud"} className="max-w-full">
          <span className="break-all">Now: {label(saved.provider)}{saved.model ? ` · ${saved.model}` : ""}</span>
        </Badge>
      </div>
      <div className="space-y-3">
        <Field label="Provider">
          <select className="w-full min-w-0 truncate" value={provider} onChange={(e) => pick(e.target.value)}>
            {choices.map((p) => {
              const off = p.id === "local" && !settings.local_available;
              return <option key={p.id} value={p.id} disabled={off}>{p.label}{off ? ` (${settings.hosted ? "local install only" : "switched off on this server"})` : ""}</option>;
            })}
          </select>
        </Field>
        {provider !== "local" && <>
          <Field label="API address" hint={provider === "custom" ? "The provider's OpenAI-compatible address; for most it ends in /v1." : undefined}>
            <input className="w-full" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" />
          </Field>
          {preset.key !== false && (
            <Field label={preset.key === "optional" ? "API key (if the provider needs one)" : "API key"}
              hint={saved.key_unreadable && saved.provider === provider ? <span className="text-warn">The saved key can no longer be read. Enter it again.</span>
                : keepsKey ? `A key ending ${saved.key_hint} is saved. Leave this empty to keep it.`
                : "Stored encrypted on the server and never shown again."}>
              <input type="password" autoComplete="off" className="w-full" value={key} onChange={(e) => setKey(e.target.value)}
                placeholder={keepsKey ? "Leave empty to keep the saved key" : "Paste the API key"} />
            </Field>
          )}
          <Field label="Model" hint={test?.models.length ? `${test.models.length} models available: start typing to pick one.` : "Click Test connection to list this provider's models."}>
            <input list={`models-${svc.id}`} className="w-full" value={model} onChange={(e) => setModel(e.target.value)}
              placeholder={preset.examples[svc.id] ? `e.g. ${preset.examples[svc.id]}` : "Model name"} />
            <datalist id={`models-${svc.id}`}>{test?.models.map((m) => <option key={m} value={m} />)}</datalist>
          </Field>
          <p className="rounded-lg border border-warn/30 bg-warn/5 p-2 text-[11px] text-warn">With this provider, {svc.sends} to {preset.label}.</p>
        </>}
        {test && (
          <div className={clsx("flex items-start gap-2 rounded-lg border p-2 text-[12px]", test.ok ? "border-ok/30 bg-ok/5 text-ok" : "border-bad/30 bg-bad/5 text-bad")}>
            {test.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span className="min-w-0 wrap-break-word">{test.detail}</span>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" loading={busy === "test"} disabled={!!busy} onClick={runTest}><PlugZap className="h-4 w-4" />Test connection</Button>
          <Button loading={busy === "save"} disabled={!!busy} onClick={save}><Save className="h-4 w-4" />Save</Button>
        </div>
      </div>
    </Panel>
  );
}

const MODES = [
  { k: "auto", l: "Automatic", d: "Every submitted idea is analysed straight away (about 4 AI calls each). Drafts only on request." },
  { k: "manual", l: "Manual", d: "Nothing is analysed until someone clicks Analyze on the idea. Saves tokens when many ideas come in." },
] as const;

/** Admin toggle: analyse ideas as soon as they are submitted, or only when someone clicks Analyze. */
function AnalysisCard() {
  const { toast } = useApp();
  const qc = useQueryClient();
  const { data } = useQuery<{ mode: string }>({ queryKey: ["analysis-mode"], queryFn: () => api("/settings/analysis") });
  const [busy, setBusy] = useState(false);
  const pick = async (mode: string) => {
    if (busy || mode === data?.mode) return;
    setBusy(true);
    try {
      await api("/admin/analysis-settings", { method: "PUT", body: { mode } });
      toast({ title: mode === "auto" ? "Automatic analysis on" : "Manual analysis on",
        body: mode === "auto" ? "New submissions are analysed straight away." : "Ideas wait until someone clicks Analyze.", tone: "ok" });
    } catch (e: any) { toast({ title: "Could not save", body: e.message, tone: "bad" }); }
    finally { setBusy(false); qc.invalidateQueries({ queryKey: ["analysis-mode"] }); }
  };
  return (
    <Panel title="When are ideas analysed?" className="mb-4">
      {!data ? <Spinner /> : (
        <div className="grid gap-2 md:grid-cols-2" role="radiogroup">
          {MODES.map((m) => (
            <button key={m.k} role="radio" aria-checked={data.mode === m.k} disabled={busy} onClick={() => pick(m.k)}
              className={clsx("cursor-pointer rounded-xl border p-3 text-left transition",
                data.mode === m.k ? "border-hud/60 bg-hud/10" : "border-ink-700 hover:border-hud/40")}>
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <span className={clsx("grid h-4 w-4 place-items-center rounded-full border", data.mode === m.k ? "border-hud" : "border-slate-500")}>
                  {data.mode === m.k && <span className="h-2 w-2 rounded-full bg-hud" />}</span>{m.l}</div>
              <div className="mt-1 text-xs text-slate-400">{m.d}</div>
            </button>))}
        </div>)}
      <p className="mt-2 text-[11px] text-slate-500">Applies to new submissions, edits, Excel imports and automatic retries. The Analyze button on each idea always works.</p>
    </Panel>
  );
}

export default function AISettings() {
  const { user } = useApp();
  const isAdmin = user?.role === "admin";
  const { data, error } = useQuery<Settings>({ queryKey: ["ai-settings"], queryFn: () => api("/admin/ai-settings"), enabled: isAdmin });
  const { data: status } = useQuery({ queryKey: ["ai-status"], queryFn: () => api("/ai/status"), enabled: isAdmin });
  return (
    <div>
      <PageHeader title="AI Settings"
        sub="Choose the model provider for each AI service: the built-in local models, or any OpenAI-compatible API with an API key." />
      {!isAdmin ? <Empty>Only an admin can change the AI settings.</Empty>
        : error ? <Empty>{(error as Error).message}</Empty>
        : !data ? <Spinner label="Loading AI settings..." />
        : <>
          {status && !(data.hosted && !status.ready && Object.values(data.services).some((s) => s.provider === "local")) && (
            <div className={clsx("mb-4 rounded-lg border px-3 py-2 text-xs", status.ready ? "border-ok/30 bg-ok/5 text-ok" : "border-warn/30 bg-warn/5 text-warn")}>
              {status.ready ? `AI ready: ${status.generation_model} for text, ${status.embedding_model} for embeddings.` : status.mode}
            </div>
          )}
          {!data.local_available && Object.values(data.services).some((s) => s.provider === "local") && (
            <div role="alert" className="mb-4 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
              {data.hosted
                ? <>AI is not set up yet. On a local install Nexus uses its own built-in AI; this hosted server needs an AI provider instead.
                    For each service still set to built-in ({SERVICES.filter((s) => data.services[s.id]?.provider === "local").map((s) => s.title).join(", ")}),
                    choose a provider such as Google Gemini or OpenAI below, enter its API key, and save.</>
                : <>The built-in local models are {data.local_reason || "not available on this server"}, so the services still set to them
                    ({SERVICES.filter((s) => data.services[s.id]?.provider === "local").map((s) => s.title).join(", ")}) do not work.
                    Choose a provider such as Google Gemini or OpenAI for each of them below, enter its API key, and save.</>}
            </div>
          )}
          <AnalysisCard />
          <div className="grid gap-4 xl:grid-cols-3">
            {SERVICES.map((s) => <ServiceCard key={s.id} svc={s} saved={data.services[s.id]} settings={data} />)}
          </div>
        </>}
    </div>
  );
}
