import type { MetadataRoute } from "next";

/** The public site's address, as metadataBase in layout.tsx. */
export const SITE_URL = "https://777training.com";

// The pages worth finding in a search. Checkout needs a plan from the pricing cards, and the intake and pay links are
// one person's own.
export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/ask", "/privacy", "/terms"].map((path) => ({ url: `${SITE_URL}${path}` }));
}
