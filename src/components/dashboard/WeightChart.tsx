import { addDays } from "@/lib/checkins/schedule";
import { shortDate, type TrackerDay, type WeekSummary } from "@/lib/sheets/tracker";

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/**
 * Daily weigh-ins as grey dots, and a line through the weekly average dots, from the client sheet's Daily Tracker.
 * The x axis is by date. A week's average sits at the midpoint of that app week's real date range (`midDate`, rounded
 * down, so the 4th day of a 7-day week), so a partly logged latest week can sit a little past its last weigh-in.
 */
export default function WeightChart({ days, weeks }: { days: TrackerDay[]; weeks: WeekSummary[] }) {
  const averages = weeks.flatMap((w) => (w.avgWeight === null ? [] : [{ week: w.week, date: w.midDate, weight: w.avgWeight }]));
  if (averages.length < 2) {
    return <p className="dash-muted m-0">Not enough tracker entries for a trend yet.</p>;
  }
  const dots = days.flatMap((d) => (d.weightLb === null ? [] : [{ date: d.date, weight: d.weightLb }]));

  const W = 480;
  const H = 190;
  const left = 44;
  const right = 460;
  const top = 20;
  const bottom = 140;

  const weights = [...dots, ...averages].map((p) => p.weight);
  const lo = Math.min(...weights);
  const hi = Math.max(...weights);
  // Even bounds whose midpoint is also a whole number, so all three axis labels are round.
  const yMin = Math.floor((lo - 0.5) / 2) * 2;
  const yMax = yMin + Math.max(Math.ceil((hi + 0.5 - yMin) / 4) * 4, 4);
  const y = (v: number) => top + ((yMax - v) / (yMax - yMin)) * (bottom - top);

  const dates = [...dots, ...averages].map((p) => p.date).sort();
  const first = dates[0];
  const final = dates[dates.length - 1];
  const d0 = dayNumber(first);
  const d1 = dayNumber(final);
  const middle = addDays(first, Math.round((d1 - d0) / 2));
  const x = (date: string) => left + 8 + ((dayNumber(date) - d0) / Math.max(d1 - d0, 1)) * (right - left - 16);

  const points = averages.map((p) => `${x(p.date).toFixed(1)},${y(p.weight).toFixed(1)}`).join(" ");
  const start = averages[0];
  const last = averages[averages.length - 1];
  const mid = (yMax + yMin) / 2;

  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={`Daily weigh-ins and weekly average bodyweight, from ${start.weight.toFixed(1)} in week ${start.week} to ${last.weight.toFixed(1)} in week ${last.week}`}
        style={{ display: "block" }}
      >
        <g stroke="var(--color-chart-grid)" strokeWidth="1">
          {[yMax, mid, yMin].map((v) => (
            <line key={v} x1={left} y1={y(v)} x2={right} y2={y(v)} />
          ))}
        </g>
        <g fill="var(--color-text-muted)" fontSize="12" textAnchor="end">
          {[yMax, mid, yMin].map((v) => (
            <text key={v} x={left - 8} y={y(v) + 4}>
              {v}
            </text>
          ))}
        </g>
        <g fill="var(--color-text-muted)" fontSize="12">
          <text x={x(first)} y={H - 18} textAnchor="start">
            {shortDate(first)}
          </text>
          {d1 - d0 >= 28 ? (
            <text x={x(middle)} y={H - 18} textAnchor="middle">
              {shortDate(middle)}
            </text>
          ) : null}
          <text x={x(final)} y={H - 18} textAnchor="end">
            {shortDate(final)}
          </text>
        </g>
        <g fill="var(--color-chart-axis)">
          {dots.map((p) => (
            <circle key={p.date} cx={x(p.date)} cy={y(p.weight)} r="2.5">
              <title>{`${shortDate(p.date)}: ${p.weight} lb`}</title>
            </circle>
          ))}
        </g>
        <polyline fill="none" stroke="var(--color-chart-1)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={points} />
        <g fill="var(--color-chart-1)" stroke="var(--color-surface)" strokeWidth="2">
          {averages.map((p) => (
            <circle key={p.week} cx={x(p.date)} cy={y(p.weight)} r={p === last ? 5.5 : 4.5}>
              <title>{`Week ${p.week} average: ${p.weight.toFixed(1)} lb`}</title>
            </circle>
          ))}
        </g>
        <text x={x(last.date)} y={y(last.weight) - 14} fill="var(--color-text)" stroke="var(--color-surface)" strokeWidth="3" paintOrder="stroke" fontSize="13" fontWeight="600" textAnchor="end">
          {last.weight.toFixed(1)}
        </text>
      </svg>
      <div className="dash-muted mt-1 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
        <span className="inline-flex items-center gap-2">
          <svg width="10" height="10" aria-hidden="true">
            <circle cx="5" cy="5" r="3" fill="var(--color-chart-axis)" />
          </svg>
          Daily weigh-in
        </span>
        <span className="inline-flex items-center gap-2">
          <svg width="22" height="10" aria-hidden="true">
            <line x1="0" y1="5" x2="22" y2="5" stroke="var(--color-chart-1)" strokeWidth="2" />
            <circle cx="11" cy="5" r="4" fill="var(--color-chart-1)" />
          </svg>
          Weekly average
        </span>
      </div>
    </div>
  );
}
