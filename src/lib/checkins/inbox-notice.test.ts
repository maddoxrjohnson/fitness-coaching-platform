import { describe, expect, it } from "vitest";
import type { InboxStatus } from "./inbox-status";
import { inboxNotice } from "./inbox-notice";
import { NOT_CONNECTED_MESSAGE } from "../sheets/google-api";

const now = new Date("2026-11-03T15:00:00Z");
const status = (over: Partial<InboxStatus> = {}): InboxStatus => ({
  state: "ok",
  checkedAt: "2026-11-03T14:55:00Z",
  lastOkAt: "2026-11-03T14:55:00Z",
  message: null,
  imported: 0,
  waiting: 0,
  otherFiles: 0,
  purged: 0,
  reasons: [],
  stoppedEarly: false,
  retries: {},
  ...over,
});

describe("inboxNotice", () => {
  it("says nothing without a status or when all is well", () => {
    expect(inboxNotice(null, now)).toBeNull();
    expect(inboxNotice(status(), now)).toBeNull();
  });

  it("gives the renew command when sign-in has expired", () => {
    const n = inboxNotice(status({ state: "signin_expired" }), now)!;
    expect(n.text).toMatch(/Google sign-in has expired.*checked 5 minutes ago/);
    expect(n.command).toMatch(/consent\.py$/);
  });

  it("links to Settings for an expired sign-in where Google is connected on the server", () => {
    const n = inboxNotice(status({ state: "signin_expired" }), now, "db")!;
    expect(n.text).toMatch(/Google connection has expired or was removed.*checked 5 minutes ago/);
    expect(n.command).toBeUndefined();
    expect(n.link).toEqual({ href: "/app/settings#google", text: "Reconnect Google on Settings" });
    expect(inboxNotice(status({ state: "signin_expired" }), now, "disk")!.link).toBeUndefined();
    const never = inboxNotice(status({ state: "signin_expired", message: NOT_CONNECTED_MESSAGE }), now, "db")!;
    expect(never.text).toMatch(/^Google is not connected, so/);
    expect(never.link).toEqual({ href: "/app/settings#google", text: "Connect Google on Settings" });
  });

  it("shows an error, the setup command, waiting zips and a stopped importer", () => {
    expect(inboxNotice(status({ state: "error", message: "The Done folder is shared" }), now)!.text).toBe(
      "Check-in inbox problem (checked 5 minutes ago): The Done folder is shared",
    );
    expect(inboxNotice(status({ state: "not_set_up" }), now)!.command).toBe("npm run checkins:inbox-setup");
    const one = inboxNotice(status({ waiting: 1, reasons: ["Set the phone time zone and your WhatsApp name first"] }), now)!;
    expect(one.text).toMatch(/^1 export in the Check-in inbox did not import yet\. Set the phone time zone and your WhatsApp name first\. They are tried again/);
    expect(one.command).toBe('DATABASE_URL="$(scripts/local-db.sh url)" npm run checkins:inbox -- --once --retry-now');
    expect(inboxNotice(status({ waiting: 2 }), now)!.text).toMatch(/^2 exports/);
    const stale = inboxNotice(status({ checkedAt: "2026-11-03T12:00:00Z", waiting: 3 }), now)!;
    expect(stale.text).toBe("The Check-in inbox was last checked 3 hours ago. Is the importer running?");
  });

  it("offers Check inbox now on the server, with no local command, for a stale or waiting inbox", () => {
    // Stale after an hour there (a 15-minute cron), two locally.
    const stale = inboxNotice(status({ checkedAt: "2026-11-03T13:50:00Z", waiting: 3 }), now, "db")!;
    expect(stale).toEqual({ text: "The Check-in inbox was last checked 70 minutes ago. The automatic check may have stopped.", checkNow: true });
    expect(inboxNotice(status({ checkedAt: "2026-11-03T13:50:00Z" }), now, "disk")).toBeNull();
    expect(inboxNotice(status({ checkedAt: "2026-11-03T14:10:00Z" }), now, "db")).toBeNull();
    const waiting = inboxNotice(status({ waiting: 2, reasons: ["Set the phone time zone and your WhatsApp name first"] }), now, "db")!;
    expect(waiting).toEqual({
      text: "2 exports in the Check-in inbox did not import yet. Set the phone time zone and your WhatsApp name first. They are tried again automatically, less often each time. Once the cause is fixed:",
      checkNow: true,
    });
    // A local copy keeps its commands and never shows the button.
    for (const s of [status({ waiting: 2 }), status({ checkedAt: "2026-11-03T12:00:00Z" })]) {
      const pc = inboxNotice(s, now, "disk")!;
      expect(pc.command).toBeDefined();
      expect(pc.checkNow).toBeUndefined();
    }
  });

  it("offers Check inbox now with a problem on the server only", () => {
    const s = status({ state: "error", message: "The Done folder is shared" });
    expect(inboxNotice(s, now, "db")).toEqual({ text: "Check-in inbox problem (checked 5 minutes ago): The Done folder is shared", checkNow: true });
    expect(inboxNotice(s, now, "disk")!.checkNow).toBeUndefined();
  });

  it("says the server's folders are not set up, with no setup command", () => {
    const n = inboxNotice(status({ state: "not_set_up" }), now, "db")!;
    expect(n.text).toBe("The Check-in inbox folders are not set up on this server yet.");
    expect(n.command).toBeUndefined();
    expect(n.checkNow).toBeUndefined();
  });
});
