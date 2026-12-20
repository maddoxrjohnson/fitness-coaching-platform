// The time zone menu on the checkout form. The page builds the list on the server and passes it in, as a browser's own
// list can differ from the server's and the two must match while the page hydrates.

export type ZoneOption = { value: string; label: string };
export type ZoneGroup = { label: string; zones: ZoneOption[] };

const US: ZoneOption[] = [
  { value: "America/New_York", label: "Eastern time (New York)" },
  { value: "America/Chicago", label: "Central time (Chicago)" },
  { value: "America/Denver", label: "Mountain time (Denver)" },
  { value: "America/Phoenix", label: "Arizona time (Phoenix)" },
  { value: "America/Los_Angeles", label: "Pacific time (Los Angeles)" },
  { value: "America/Anchorage", label: "Alaska time (Anchorage)" },
  { value: "Pacific/Honolulu", label: "Hawaii time (Honolulu)" },
];

/** The menu's group for each area of the zone names, in menu order. */
const AREAS: Record<string, string> = {
  America: "Americas",
  Europe: "Europe",
  Africa: "Africa",
  Asia: "Asia",
  Australia: "Australia",
  Pacific: "Pacific",
  Atlantic: "Atlantic",
  Indian: "Indian Ocean",
  Arctic: "Arctic",
  Antarctica: "Antarctica",
};

/** Places the zone list still has under an old spelling. Only the label changes; the zone sent is the listed one. */
const RENAMED: Record<string, string> = {
  "Africa/Asmera": "Asmara",
  "America/Coral_Harbour": "Atikokan",
  "America/Godthab": "Nuuk",
  "Asia/Calcutta": "Kolkata",
  "Asia/Katmandu": "Kathmandu",
  "Asia/Rangoon": "Yangon",
  "Asia/Saigon": "Ho Chi Minh City",
  "Atlantic/Faeroe": "Faroe",
  "Europe/Kiev": "Kyiv",
  "Pacific/Enderbury": "Kanton",
  "Pacific/Ponape": "Pohnpei",
  "Pacific/Truk": "Chuuk",
};

/** A zone as people read it: "London", "Salta, Argentina"; a name that is not a place (UTC) stays as it is. */
export function zoneLabel(zone: string): string {
  const [area, ...place] = zone.split("/");
  if (!AREAS[area] || !place.length) return zone;
  return RENAMED[zone] ?? place.reverse().join(", ").replaceAll("_", " ");
}

/** The whole menu: the US zones under their everyday names, then every other zone by area and place, and UTC. */
export function zoneGroups(zones: readonly string[] = Intl.supportedValuesOf("timeZone")): ZoneGroup[] {
  const us = new Set(US.map((z) => z.value));
  const rest = Object.entries(AREAS).map(([area, label]) => ({
    label,
    zones: zones
      .filter((z) => z.startsWith(`${area}/`) && !us.has(z))
      .map((value) => ({ value, label: zoneLabel(value) }))
      .sort((a, b) => a.label.localeCompare(b.label, "en")),
  }));
  // Not in the runtime's list, but some browsers report it.
  const other = { label: "Other", zones: [{ value: "UTC", label: "UTC" }] };
  return [{ label: "United States", zones: US }, ...rest.filter((g) => g.zones.length), other];
}

/**
 * The option to add when the zone to show is not in the menu, as a browser may name its zone differently from the
 * server's list (Asia/Kolkata for Asia/Calcutta); null when none is needed. Without it the menu would show no zone while
 * the form sends one.
 */
export function unlistedZone(groups: ZoneGroup[], zone: string): ZoneOption | null {
  if (!zone || groups.some((g) => g.zones.some((z) => z.value === zone))) return null;
  return { value: zone, label: zoneLabel(zone) };
}
