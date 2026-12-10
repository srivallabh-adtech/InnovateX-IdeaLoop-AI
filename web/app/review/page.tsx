"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, GitMerge, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useApp } from "@/app/providers";
import { PageHeader } from "@/components/Shell";
import { Avatar, Badge, Button, Empty, Panel, ScoreRing, Spinner, StatusPill } from "@/components/ui";
import { ago, api } from "@/lib/api";

export default function Review() {
  const { user, toast } = useApp();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ideas", "review"], queryFn: () => api("/ideas?status=Submitted,Under Review,Parked") });
  const [reason, setReason] = useState<Record<string, string>>({});
  if (!data) return <Spinner />;
  const sorted = [...data].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const analyze = async (id: string) => {   // manual analysis mode: run it on request
    try { await api(`/ideas/${id}/analyze`, { method: "POST" }); toast({ title: `${id}: analysis queued`, tone: "hud" }); qc.invalidateQueries(); }
    catch (e: any) { toast({ title: "Could not analyse", body: e.message, tone: "bad" }); }
  };
  const act = async (id: string, status: string) => {
    try { await api(`/ideas/${id}/decision`, { body: { status, reason: reason[id] || "" } }); toast({ title: `${id} → ${status}`, tone: "ok" }); qc.invalidateQueries(); }
    catch (e: any) { toast({ title: "Not allowed", body: e.message, tone: "bad" }); }
  };
  return (
    <div>
      <PageHeader title="Review Queue" sub="Ranked by AI score. AI recommends; reviewers advise; admins decide." />
      {!sorted.length ? <Empty>Queue is clear.</Empty> : (
        <div className="space-y-2.5">
          {sorted.map((i: any) => (
            <Panel key={i.id} bodyClass="!pt-4">
              <div className="flex flex-wrap items-center gap-4">
                <ScoreRing value={i.score} size={58} stroke={5} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2"><Link href={`/ideas/${i.id}`} className="text-[15px] font-medium text-white hover:text-hud">{i.title}</Link><StatusPill status={i.status} /></div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-slate-500"><span className="num">{i.id}</span>· {i.department} · <Avatar name={i.author?.name} size={16} />{i.author?.name} · {ago(i.created_at)}</div>
                  <p className="mt-1 line-clamp-2 text-[12.5px] text-slate-400">{i.description}</p>
                </div>
                <div className="flex w-full flex-col gap-1.5 md:w-[420px]">
                  <div className="flex items-center gap-1.5">
                    {i.recommendation && <Badge tone={i.recommendation === "approve" ? "ok" : i.recommendation === "revise" ? "warn" : "slate"}>AI suggests: {i.recommendation}</Badge>}
                    {i.ai_status !== "ready" && <Badge tone="hud">{i.ai_status === "idle" ? "Not analysed yet" : `AI ${i.ai_status}`}</Badge>}
                    {["idle", "stale", "failed"].includes(i.ai_status) && <Button size="sm" variant="ghost" onClick={() => analyze(i.id)}><RefreshCw className="h-3 w-3" />Analyze</Button>}
                  </div>
                  <input placeholder="Reason / feedback" className="text-xs" value={reason[i.id] || ""} onChange={(e) => setReason({ ...reason, [i.id]: e.target.value })} />
                  <div className="flex flex-wrap gap-1.5">
                    {i.status === "Parked" ? <Button size="sm" variant="ghost" onClick={() => act(i.id, "Under Review")}>Reopen</Button> : <>
                      <Button size="sm" variant="ghost" onClick={() => act(i.id, "Needs Revision")}><RefreshCw className="h-3 w-3" />Revise</Button>
                      <Button size="sm" variant="ghost" onClick={() => act(i.id, "Parked")}>Park</Button>
                      {user?.role === "admin" && <Button size="sm" variant="danger" onClick={() => act(i.id, "Rejected")}>Reject</Button>}
                      {user?.role === "admin" && <Button size="sm" variant="ok" onClick={() => act(i.id, "Approved")}><CheckCircle2 className="h-3 w-3" />Approve</Button>}
                    </>}
                  </div>
                </div>
              </div>
            </Panel>))}
        </div>)}
    </div>
  );
}
