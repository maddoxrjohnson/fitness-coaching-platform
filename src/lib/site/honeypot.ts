/** The field of the public forms that people never see (src/components/form/Honeypot.tsx); a filled one is a bot. */
export const HONEYPOT = "company_url_2";

/** What a form's hidden field holds, empty from anyone but a bot. */
export const honeypotOf = (data: FormData): string => String(data.get(HONEYPOT) ?? "");
