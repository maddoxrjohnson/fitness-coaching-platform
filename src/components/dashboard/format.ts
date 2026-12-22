/** A whole number with thousands separators, as "2,400". */
export const whole = (v: number) => Math.round(v).toLocaleString("en-US");

/** A time zone's name in words at an instant ("Eastern Daylight Time"), or the zone itself without one. */
export const timeZoneName = (tz: string, at: Date): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "long" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? tz;

/** A change with its sign; a change that rounds to nothing has none. */
export function signed(v: number, places: number): string {
  const r = Math.round(v * 10 ** places) / 10 ** places;
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(places)}`;
}
