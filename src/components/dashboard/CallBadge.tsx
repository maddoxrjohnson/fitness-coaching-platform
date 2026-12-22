/** By an intake whose client asked for a video call before their plan starts. Shape and word as well as colour, as Under18Badge.
 * `className` places it: ml-2 after an answer (the default), none in a header row with its own gaps. */
export default function CallBadge({ className = "ml-2" }: { className?: string }) {
  return (
    <span className={`dash-badge ${className} inline-flex items-center gap-1.5 align-middle`}>
      <svg viewBox="0 0 12 10" width="12" height="10" aria-hidden="true">
        <path d="M0.5 2h7v6h-7ZM8 4.2 11.5 2v6L8 5.8Z" fill="currentColor" />
      </svg>
      Wants a call
    </span>
  );
}
