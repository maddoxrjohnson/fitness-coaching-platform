const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** Whether a value a page sent back is a real UTC time as `Date.toISOString` writes one (the milliseconds may be left out). */
export const isIsoInstant = (v: unknown): v is string => typeof v === "string" && ISO.test(v) && !Number.isNaN(new Date(v).getTime());
