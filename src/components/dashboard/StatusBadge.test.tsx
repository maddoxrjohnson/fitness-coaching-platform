import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DisplayStatus } from "@/lib/dashboard/status";
import { FlagBadge } from "./checkins/QuestionnaireMessage";
import StatusBadge from "./StatusBadge";

const CASES: [DisplayStatus, string, string][] = [
  ["missed", "missed", "Missed"],
  ["overdue", "overdue", "Overdue"],
  ["incomplete", "incomplete", "Incomplete"],
  ["to_review", "to-review", "To review"],
  ["waiting", "waiting", "Waiting"],
  ["done", "done", "Done"],
  ["due", "due", "Due"],
  ["off_schedule", "off-schedule", "Off schedule"],
  ["no_schedule", "no-schedule", "No schedule"],
];

describe("StatusBadge", () => {
  it.each(CASES)("%s is a badge with its shape, word and token pair", (status, token, word) => {
    const html = renderToStaticMarkup(<StatusBadge status={status} />);
    expect(html).toContain('class="status-badge"');
    expect(html).toContain(`color:var(--color-status-${token});background:var(--color-status-${token}-bg)`);
    expect(html).toMatch(new RegExp(`<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">.+</svg>${word}</span>$`));
  });
});

describe("FlagBadge", () => {
  it.each(["missing", "repeated", "empty", "invalid"] as const)("names the %s flag in the flag colours with a pennant", (flag) => {
    const html = renderToStaticMarkup(<FlagBadge flag={flag} />);
    expect(html).toContain('class="status-badge"');
    expect(html).toContain("color:var(--color-flag);background:var(--color-flag-bg)");
    expect(html).toMatch(new RegExp(`<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">.+</svg>Check: ${flag}</span>$`));
  });
});
