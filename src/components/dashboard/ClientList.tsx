import Link from "next/link";
import type { ClientListItem } from "@/lib/dashboard/queries";
import NeedsReviewBadge from "./checkins/NeedsReviewBadge";
import StatusBadge from "./StatusBadge";

function Row({ c, active, q }: { c: ClientListItem; active: boolean; q: string }) {
  return (
    <li>
      <Link
        href={`/app?client=${c.id}${q ? `&q=${encodeURIComponent(q)}` : ""}`}
        className={`dash-row ${active ? "is-active" : ""}`}
        aria-current={active ? "true" : undefined}
      >
        <span className="dash-avatar">{c.initials}</span>
        <span className="min-w-0 grow">
          <span className="block font-semibold">{c.name}</span>
          {c.line ? <span className="dash-muted block text-[13px]">{c.line}</span> : null}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <StatusBadge status={c.status.display} />
          {c.reviewCount > 0 ? <NeedsReviewBadge count={c.reviewCount} /> : null}
        </span>
      </Link>
    </li>
  );
}

export default function ClientList({
  clients,
  selectedId,
  q = "",
  onboarding = 0,
}: {
  clients: ClientListItem[];
  selectedId: string | null;
  q?: string;
  /** How many are on the Pipeline but not on this list yet. */
  onboarding?: number;
}) {
  const needs = clients.filter((c) => c.status.needsAttention || c.reviewCount > 0);
  const rest = clients.filter((c) => !c.status.needsAttention && c.reviewCount === 0);
  return (
    <nav aria-label="Clients">
      <form action="/app" method="get" role="search" className="mb-[18px] flex gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search clients"
          aria-label="Search clients by name or status"
          autoComplete="off"
          className="dash-input min-w-0 grow"
        />
        {q ? (
          <Link href="/app" className="dash-muted self-center text-[13px]">
            Clear
          </Link>
        ) : null}
      </form>
      <Link href="/app/clients/new" className="dash-muted mb-[18px] block text-[13px] underline underline-offset-4">
        Add a client
      </Link>
      {clients.length === 0 ? <p className="dash-muted m-0">{q ? `No clients match "${q}".` : onboarding > 0 ? "No active clients yet." : "No clients yet."}</p> : null}
      {needs.length > 0 ? (
        <>
          <h2 className="dash-group">Needs you</h2>
          <ul className="dash-list">
            {needs.map((c) => (
              <Row key={c.id} c={c} active={c.id === selectedId} q={q} />
            ))}
          </ul>
        </>
      ) : null}
      {rest.length > 0 ? (
        <>
          <h2 className="dash-group">{needs.length > 0 ? "Everyone else" : "Clients"}</h2>
          <ul className="dash-list">
            {rest.map((c) => (
              <Row key={c.id} c={c} active={c.id === selectedId} q={q} />
            ))}
          </ul>
        </>
      ) : null}
    </nav>
  );
}
