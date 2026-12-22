import type { MetadataRoute } from "next";
import { isSiteOnly } from "@/lib/demo";
import { SITE_ADDRESS } from "@/lib/site/address";

// Nothing is disallowed: pages kept out of search say noindex themselves (a page blocked here could not be read to see
// it), and the coach copy, where the proxy answers 404 for this file, the previews and the demo send X-Robots-Tag
// (next.config.ts). Only the public copy names the sitemap.
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/" }, ...(isSiteOnly() ? { sitemap: `${SITE_ADDRESS}/sitemap.xml` } : {}) };
}
