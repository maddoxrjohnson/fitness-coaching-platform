/** Shape and word as well as colour, like the status badges. */
export default function NeedsReviewBadge({ count }: { count: number }) {
  return (
    <span className="dash-badge inline-flex items-center gap-1.5" aria-label={`Needs review: ${count}`}>
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
        <path d="M5 1 9.5 9H0.5Z" fill="currentColor" />
      </svg>
      Needs review {count}
    </span>
  );
}
