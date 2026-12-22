import type { MetadataRoute } from "next";
import { SITE_ADDRESS } from "@/lib/site/address";

// The pages worth finding in a search. Checkout needs a plan from the pricing cards, and the intake and pay links are
// one person's own.
export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/ask", "/privacy", "/terms"].map((path) => ({ url: `${SITE_ADDRESS}${path}` }));
}
