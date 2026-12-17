const BLOCKED = new Set(["__proto__", "constructor", "prototype"]);
const NON_PLAN_FIELDS = new Set(["clientId", "reason"]);

/**
 * Turns submitted form fields named with dotted paths (targets.high.protein) into a nested object.
 * Framework fields and the non-plan fields are skipped, and path segments that could pollute
 * object prototypes are rejected.
 */
export function formToObject(entries: Iterable<[string, FormDataEntryValue]>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (key.startsWith("$") || NON_PLAN_FIELDS.has(key) || typeof value !== "string") continue;
    const parts = key.split(".");
    if (parts.some((p) => p === "" || BLOCKED.has(p))) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const next = node[parts[i]];
      node = (typeof next === "object" && next !== null ? next : (node[parts[i]] = {})) as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = value;
  }
  return root;
}

type Values = Record<string, unknown>;

/** The plan as the editor holds it: every value a string. An unset optional number (water) is null in the plan and an empty field in the form. */
export const toStrings = (v: unknown): unknown =>
  v !== null && typeof v === "object"
    ? Object.fromEntries(Object.entries(v as Values).map(([k, x]) => [k, toStrings(x)]))
    : v === null
      ? ""
      : String(v);

/** The editor's values as dotted field paths (targets.high.protein) and their strings, as the form posts them. */
export function flattenValues(values: Values, prefix = ""): [string, string][] {
  return Object.entries(values).flatMap(([k, v]) =>
    v !== null && typeof v === "object"
      ? flattenValues(v as Values, prefix ? `${prefix}.${k}` : k)
      : ([[prefix ? `${prefix}.${k}` : k, String(v)]] as [string, string][]),
  );
}

/** The string at a dotted path, or "" when there is none. */
export function getAt(values: Values, path: string): string {
  let n: unknown = values;
  for (const p of path.split(".")) n = (n as Values)?.[p];
  return typeof n === "string" ? n : "";
}

/** Compares as saving would: 180.0 equals 180 and surrounding spaces do not count. */
export function sameValue(a: string, b: string): boolean {
  const x = a.trim();
  const y = b.trim();
  return x === y || (x !== "" && y !== "" && Number(x) === Number(y));
}
