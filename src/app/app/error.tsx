"use client";

/**
 * A page of the coach app that failed to load. `retry` asks the server for the page again; Next's `reset` would only
 * draw the same failed answer once more. It never shows the error: the server logs its own.
 */
export default function AppError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <h1 className="dash-display m-0 text-[28px]">Something went wrong</h1>
        <p className="dash-muted m-0 max-w-[56ch]">
          That page could not load. Nothing was changed. Try again, and if it keeps happening, check that the database is reachable.
        </p>
        <div>
          <button type="button" className="dash-btn" onClick={() => retry()}>
            Try again
          </button>
        </div>
      </section>
    </div>
  );
}
