/**
 * The public contact email, from SITE_CONTACT_EMAIL. It is never written into the source. The legal pages are
 * prerendered, so the value set when `next build` runs is the one they show; change it and rebuild.
 */
export function contactEmail(): string | null {
  const value = process.env.SITE_CONTACT_EMAIL?.trim();
  return value ? value : null;
}

export const CONTACT_EMAIL_MISSING = "the contact email is not set yet";
