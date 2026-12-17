"use client";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <h1 className="dash-display m-0 text-[28px]">Something went wrong</h1>
        <p className="dash-muted m-0 max-w-[56ch]">
          That page could not load. Nothing was changed. Try again, and if it keeps happening, check that the database is reachable.
        </p>
        <div>
          <button type="button" className="dash-btn" onClick={reset}>
            Try again
          </button>
        </div>
      </section>
    </div>
  );
}
