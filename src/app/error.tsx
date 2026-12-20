"use client";

import Image from "next/image";

/**
 * A page that failed to load, on the public site or sign-in, or the dashboard's own layout (its pages have
 * src/app/app/error.tsx). It never shows or logs the error: the server logs its own. The footer is left out, as it
 * reads settings only the server has.
 */
export default function SiteError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="surface-felt sign-in">
      <header className="site-header">
        {/* Full loads, not Links, here and below: on the home page's own error a Link to "/" goes nowhere. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" aria-label="777 Training and Nutrition, home">
          <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
        </a>
      </header>
      <section className="surface-panel sign-in-panel">
        <h1 className="display display-md m-0">Something went wrong</h1>
        <p className="m-0 text-[length:var(--text-body-lg)] text-[var(--color-text-muted)]">
          This page could not load. Try again, or come back in a minute.
        </p>
        <div className="flex flex-wrap items-center gap-5">
          <button type="button" className="pill pill-primary" onClick={() => retry()}>
            Try again
          </button>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="underline underline-offset-4 text-[var(--color-link)]" href="/">
            Back to the home page
          </a>
        </div>
      </section>
    </main>
  );
}
