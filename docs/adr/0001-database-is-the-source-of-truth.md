# 1. The database is the source of truth; the client's spreadsheet is a view

## Context

Before this app, each client's plan lived in a copy of a large Google Sheets workbook. One workbook held everything:
the client's daily tabs, plus the coach's panel, the food and macro bank, the check-in log and the plan history. The
formulas tied all of it together. Clients liked their sheet and the trackers in it, so it had to stay. But anything
in it was one sharing mistake away from the client: coach notes, other tabs' data, the whole food bank.

## Decision

- **Plans live in Postgres, versioned.** Every change to targets, meals, cardio or training is a new plan version and
  a field-level diff (old value, new value, time, optional reason). That replaces the workbook's "freeze from week N"
  rows.
- **The client's file is generated, and only holds what the client should see:** the nine client tabs (dashboard,
  daily tracker, day plans, training, logbook, supplements, food swaps). The coach's panel and the food bank are
  removed from the copy; the check-in log and the change log stay in the app.
- **The app resolves the plan's numbers itself** from its own food bank and writes them into the sheet. The few
  formulas the client's tabs keep are rewritten so they no longer point at the coach's tabs, so the client's file
  needs no hidden lookup tabs.
- **Clients can edit only their input cells** (weight, cardio and so on). The rest of the sheet is protected, and the
  app reads the trackers back on a schedule.
- **New client files start private.** Once the first plan is saved, the coach makes a draft copy, which the app
  checks is shared with no one but the app's own service account; the coach shares it by hand when it's ready.

## Correctness gate

Moving the arithmetic out of the spreadsheet risked small differences in the numbers clients see. A golden test
(`scripts/golden-plans.ts` with `scripts/golden_compare.py`) builds sample plans, has LibreOffice recalculate them with
the template's own formulas, and requires the app's values to match (to a millionth). It needs the private template
workbook, so it's run by hand rather than in CI.

## Consequences

- One place to query, version and audit, and nothing private in the client's file.
- The sheet is a rendering target, so changes to its look are code (`src/lib/sheets/`), tested like everything else.
- The cost is a sync layer: the app has to handle Google API limits, expired sign-ins and a client editing a cell
  they shouldn't. Those cases are handled explicitly and tested.
