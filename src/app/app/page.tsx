import { Suspense } from "react";
import Dashboard from "@/components/dashboard/Dashboard";

export default function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense
      fallback={
        <div className="dash-shell">
          <p className="dash-muted">Loading clients</p>
        </div>
      }
    >
      <Dashboard searchParams={props.searchParams} />
    </Suspense>
  );
}
