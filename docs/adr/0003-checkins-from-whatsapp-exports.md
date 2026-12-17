# 3. Check-ins come from WhatsApp chat exports, and there's no AI in coaching decisions

## Context

Clients send check-in photos and a questionnaire over WhatsApp, on a schedule set per client (weekly, or more often in
contest prep), and that shouldn't change for them. The coach needed those check-ins in the app: photos side by side,
answers as fields, and a clear view of who is late.

The WhatsApp Business API was the obvious route. It was rejected: it needs business verification and app review (or a
paid third party that sees every message), a public webhook, and it changes how the coach's own phone works (linked
devices, disappearing messages, broadcast lists). Unofficial bots and browser automation break WhatsApp's terms and
risk the business number.

## Decision

- **The coach exports a client's chat** (with media) from the phone to a Google Drive folder. The app polls that
  folder, imports each export and moves it to a "done" folder only after every photo is stored and verified.
- **Imports are idempotent.** Each message gets a fingerprint and each photo a content hash, so re-importing an
  overlapping export adds only what's new, and nothing the coach corrected is overwritten.
- **Only check-ins are kept,** not the whole chat. Photos sent on a day that isn't a check-in day wait in a holding
  tray for the coach to attach or dismiss. Photo metadata is stripped before storage.
- **Schedules are judged in the client's time zone,** with daylight-saving changes handled. A day counts as missed
  only once an export covers it, so there are no false alarms.
- **No AI.** Questionnaire answers are split at the template's question lines, a fixed mechanical match. A missing or
  invalid answer is flagged for the coach to fill in, and the original message is always kept as sent. The app never
  suggests plan changes, drafts replies or messages a client.

## Consequences

- No vendor approval, no messaging costs, and nothing changes for clients.
- Importing takes one manual step per client from the coach.
- Each export repeats the whole chat, so imports re-read old messages; hashing makes that cheap.
- Every coaching decision stays with the coach, by design.
