import type { Plan } from "./types";

export type FieldValue = string | number | boolean | null;
export type FieldChange = { fieldPath: string; oldValue: FieldValue; newValue: FieldValue };

function flatten(value: unknown, prefix: string, out: Map<string, FieldValue>) {
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else {
    out.set(prefix, value as FieldValue);
  }
}

/** Field-level differences between two plans, as dotted paths (e.g. targets.high.protein), in a stable order. */
export function diffPlans(before: Plan, after: Plan): FieldChange[] {
  const a = new Map<string, FieldValue>();
  const b = new Map<string, FieldValue>();
  flatten(before, "", a);
  flatten(after, "", b);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  const changes: FieldChange[] = [];
  for (const p of paths) {
    const o = a.get(p) ?? null;
    const n = b.get(p) ?? null;
    if (o !== n) changes.push({ fieldPath: p, oldValue: o, newValue: n });
  }
  return changes;
}
