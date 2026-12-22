/**
 * Which of a plan part's cells (addresses by tab) a set of writes leaves out, as "Tab!A1" in the order given: empty when
 * the writes hold every one as a plain value, or none of them (the plan does not manage that part; the tabs' other cells
 * do not count). The read-back only looks at written cells, so a part written only in part would leave the rest of its
 * cells as they were, unseen.
 */
export function cellsLeftOut(writes: Record<string, Record<string, unknown>>, part: Iterable<readonly [tab: string, addresses: ReadonlySet<string>]>): string[] {
  const all = [...part].flatMap(([tab, addresses]) => [...addresses].map((address) => ({ tab, address })));
  const missing = all.filter(({ tab, address }) => {
    const value = writes[tab]?.[address];
    return typeof value !== "string" && typeof value !== "number";
  });
  return missing.length === all.length ? [] : missing.map(({ tab, address }) => `${tab}!${address}`);
}
