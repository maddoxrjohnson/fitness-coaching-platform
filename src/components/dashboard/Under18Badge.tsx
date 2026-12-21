/** By an intake's date of birth under 18: coaching is for adults, but the intake was taken (they had paid). Shape and word as well as colour. */
export default function Under18Badge() {
  return (
    <span className="dash-badge ml-2 inline-flex items-center gap-1.5 align-middle">
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
        <path d="M5 1 9.5 9H0.5Z" fill="currentColor" />
      </svg>
      Under 18
    </span>
  );
}
