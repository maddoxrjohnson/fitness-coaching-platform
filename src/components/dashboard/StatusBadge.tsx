import type { DisplayStatus } from "@/lib/dashboard/status";

/**
 * The guide's word, token and shape for each status, so none rests on colour alone. Shapes are the guide's, on a
 * 16-unit grid drawn at 13 px in the badge's text colour.
 */
const BADGES: Record<DisplayStatus, { token: string; word: string; shape: React.ReactNode }> = {
  missed: { token: "missed", word: "Missed", shape: <path d="M8 2l6 6-6 6-6-6z" /> },
  overdue: { token: "overdue", word: "Overdue", shape: <path d="M8 2.5l6.2 11H1.8z" /> },
  incomplete: {
    token: "incomplete",
    word: "Incomplete",
    shape: (
      <>
        <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path d="M2.5 8h11v4a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12z" />
      </>
    ),
  },
  to_review: { token: "to-review", word: "To review", shape: <circle cx="8" cy="8" r="4.5" /> },
  waiting: {
    token: "waiting",
    word: "Waiting",
    shape: <circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" strokeWidth="2" />,
  },
  done: {
    token: "done",
    word: "Done",
    shape: <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />,
  },
  due: {
    token: "due",
    word: "Due",
    shape: (
      <>
        <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path d="M8 4.8V8.4l2.4 1.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  off_schedule: {
    token: "off-schedule",
    word: "Off schedule",
    shape: <path d="M1.8 10.5l3.4-4 3 3 3.2-4.5 2.8 2.6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  },
  no_schedule: { token: "no-schedule", word: "No schedule", shape: <rect x="3" y="7" width="10" height="2.4" rx="1.2" /> },
};

export default function StatusBadge({ status }: { status: DisplayStatus }) {
  const b = BADGES[status];
  return (
    <span
      className="status-badge"
      style={{ color: `var(--color-status-${b.token})`, background: `var(--color-status-${b.token}-bg)` }}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
        {b.shape}
      </svg>
      {b.word}
    </span>
  );
}
