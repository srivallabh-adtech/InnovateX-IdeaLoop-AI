"use client";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "./api";

/** One idea field's rule, as the server enforces it (GET /api/rules). */
export interface Rule { label: string; required: boolean; min: number; max: number; hint?: string }
export type IdeaField = "title" | "department" | "description" | "expected_impact";
export type Errors = Partial<Record<IdeaField, string>>;

/** Used until /api/rules answers; the same values as server/app/intake.py. */
export const DEFAULT_RULES: Record<IdeaField, Rule> = {
  title: { label: "Title", required: true, min: 3, max: 200 },
  department: { label: "Department", required: false, min: 0, max: 40 },
  description: { label: "Description", required: true, min: 10, max: 5000 },
  expected_impact: { label: "Expected impact", required: false, min: 0, max: 1000 },
};

export function useRules(): Record<IdeaField, Rule> {
  const q = useQuery({ queryKey: ["rules"], queryFn: () => api("/rules"), staleTime: Infinity, retry: false });
  const f = q.data?.fields;
  if (!f) return DEFAULT_RULES;
  return Object.fromEntries((Object.keys(DEFAULT_RULES) as IdeaField[]).map((k) =>
    [k, { ...DEFAULT_RULES[k], ...f[k], label: DEFAULT_RULES[k].label }])) as Record<IdeaField, Rule>;
}

export function fieldError(r: Rule, value: string): string {
  const v = (value || "").trim();
  if (!v) return r.required ? `${r.label} is required` : "";
  if (v.length < r.min) return `${r.label} needs at least ${r.min} characters (${r.min - v.length} more)`;
  if (v.length > r.max) return `${r.label} is too long: ${v.length} of max ${r.max} characters`;
  return "";
}

/** Errors for the given fields of a form (only the fields listed are checked). */
export function validate(rules: Record<IdeaField, Rule>, form: Partial<Record<IdeaField, string>>, fields: IdeaField[]): Errors {
  const out: Errors = {};
  for (const k of fields) { const e = fieldError(rules[k], form[k] ?? ""); if (e) out[k] = e; }
  return out;
}

/** The server's 422 answer, as one message per field (empty when it is not a field error). */
export function serverErrors(e: unknown): Errors {
  if (!(e instanceof ApiError) || e.status !== 422 || !Array.isArray(e.detail)) return {};
  const out: Errors = {};
  for (const d of e.detail) {
    const k = d?.loc?.[d.loc.length - 1];
    if (k in DEFAULT_RULES && !out[k as IdeaField]) out[k as IdeaField] = String(d.msg || "Invalid value").replace(/^Value error, /, "");
  }
  return out;
}
