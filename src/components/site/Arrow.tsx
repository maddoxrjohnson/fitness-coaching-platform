const path = <path d="M4 12 12 4M6 4h6v6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />;

/** The arrow on the site's green buttons and the paper's black and felt-green ones. The second copy waits outside the box for the hover. */
export default function Arrow() {
  return (
    <span className="arw" aria-hidden="true">
      <i>
        <svg viewBox="0 0 16 16" width="14" height="14">
          {path}
        </svg>
      </i>
      <i>
        <svg viewBox="0 0 16 16" width="14" height="14">
          {path}
        </svg>
      </i>
    </span>
  );
}
