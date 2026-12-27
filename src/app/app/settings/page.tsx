import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { AlertsSwitchForm, SendTestAlertForm } from "@/components/dashboard/AlertsForms";
import CheckInboxNowForm from "@/components/dashboard/CheckInboxNowForm";
import { ConnectGoogleButton, DisconnectGoogleForm } from "@/components/dashboard/GoogleConnectForms";
import ImporterCommands from "@/components/dashboard/ImporterCommands";
import { SignOutEverywhereForm } from "@/components/dashboard/SessionsForms";
import ImportSettingsForm from "@/components/dashboard/checkins/ImportSettingsForm";
import StandardTextsDefaultsForm from "@/components/dashboard/StandardTextsDefaultsForm";
import { coachDate, coachTime } from "@/components/dashboard/coach-time";
import { getDb } from "@/db/client";
import { type AlertsState, getAlertsState } from "@/lib/alerts/state";
import { requireCoach } from "@/lib/auth";
import { getImportSettings } from "@/lib/checkins/import-settings";
import { INBOX_RETRY_NOW_COMMAND, INBOX_RUN_COMMAND } from "@/lib/checkins/inbox-notice";
import { getInboxStatus } from "@/lib/checkins/inbox-status";
import { isDemo } from "@/lib/demo";
import { googleStore } from "@/lib/google/env";
import { connectResultText } from "@/lib/google/result-text";
import { type GoogleConnection, getGoogleConnection } from "@/lib/google/store";
import { getStandardTextDefaults } from "@/lib/plan/standard-texts-defaults";
import { plural } from "@/lib/plural";
import { RENEW_TOKEN_COMMAND } from "@/lib/sheets/google-api";

const STATE_LABEL = { ok: "Working", signin_expired: "Google sign-in expired", not_set_up: "Folders not set up", error: "Problem" } as const;

const COMMANDS = [
  { what: "Run the importer (checks the inbox every few minutes until stopped)", command: INBOX_RUN_COMMAND },
  { what: "Check the inbox once and retry waiting exports now", command: INBOX_RETRY_NOW_COMMAND },
  { what: "Make the Check-in inbox and Done folders", command: "npm run checkins:inbox-setup" },
];
const RENEW = { what: "Renew the Google sign-in (in a normal terminal, as the coaching account)", command: RENEW_TOKEN_COMMAND };

const when = (iso: string | null) => (iso ? coachTime(new Date(iso)) : "never");
const day = (iso: string) => (iso ? coachDate(new Date(iso)) : "an unknown date");

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Where this copy keeps the Google sign-in; "invalid" for an unknown GOOGLE_STORE. */
type GoogleMode = "db" | "disk" | "demo" | "invalid";
/** The stored connection, null when there is none; "malformed" when what is stored cannot be used, "unreadable" when the read failed. */
type GoogleAccount = GoogleConnection | "malformed" | "unreadable" | null;

// Where this copy keeps the Google sign-in: connected from here on the server (db), or locally saved files (disk).
function GooglePanel({ mode, account, result }: { mode: GoogleMode; account: GoogleAccount; result: ReturnType<typeof connectResultText> }) {
  return (
    <div id="google" className="dash-panel flex flex-col gap-3 p-5">
      <h2 className="m-0 text-[14px] font-semibold">Google</h2>
      {result ? (
        result.error ? (
          <p role="alert" className="dash-err m-0">
            {result.text}
          </p>
        ) : (
          <p role="status" className="dash-muted m-0 text-[13px]">
            {result.text}
          </p>
        )
      ) : null}
      {mode === "demo" ? (
        <p className="dash-muted m-0 text-[14px]">The demo has no Google account.</p>
      ) : mode === "disk" ? (
        <p className="dash-muted m-0 text-[14px]">This copy uses the Google sign-in saved on this computer.</p>
      ) : mode === "invalid" ? (
        <p role="alert" className="dash-err m-0">
          GOOGLE_STORE is set to an unknown value, so Google cannot be used.
        </p>
      ) : account === "unreadable" ? (
        <p role="alert" className="dash-err m-0">
          The Google connection could not be read. Reload the page.
        </p>
      ) : account === "malformed" ? (
        <>
          <p role="alert" className="dash-err m-0">
            A Google connection is saved but cannot be read. Disconnect it, then connect Google again.
          </p>
          <DisconnectGoogleForm />
        </>
      ) : account ? (
        <>
          <p className="m-0 text-[14px]">
            Connected as {account.email} since {day(account.connectedAt)}.
          </p>
          <ConnectGoogleButton label="Reconnect" />
          <DisconnectGoogleForm />
        </>
      ) : (
        <>
          <p className="m-0 text-[14px]">Not connected.</p>
          <ConnectGoogleButton label="Connect Google" />
        </>
      )}
    </div>
  );
}

// The plan sheets' look: a link to the page that restyles them, once Google can be used.
function SheetLookPanel({ mode, account }: { mode: GoogleMode; account: GoogleAccount }) {
  const ready = mode === "disk" || (mode === "db" && account !== null && typeof account === "object");
  return (
    <div id="sheet-look" className="dash-panel flex flex-col gap-3 p-5">
      <h2 className="m-0 text-[14px] font-semibold">Plan sheet look</h2>
      {mode === "demo" ? (
        <p className="dash-muted m-0 text-[14px]">The demo has no Google account, so it has no sheets to restyle.</p>
      ) : ready ? (
        <>
          <p className="dash-muted m-0 max-w-[60ch]">Restyle the templates, the test sheet and each client&apos;s sheet to the new look, one sheet at a time.</p>
          <Link href="/app/settings/sheet-look" className="text-[14px] underline underline-offset-4">
            Open Plan sheet look
          </Link>
        </>
      ) : (
        <p className="dash-muted m-0 text-[14px]">Connect Google above first.</p>
      )}
    </div>
  );
}

// The coach alerts email (the server's copy only): on or off, a test send, and how the last send went.
function AlertsPanel({ mode, state }: { mode: GoogleMode; state: AlertsState | "unreadable" | null }) {
  return (
    <div id="alerts" className="dash-panel flex flex-col gap-3 p-5">
      <h2 className="m-0 text-[14px] font-semibold">Alerts</h2>
      {mode === "demo" ? (
        <p className="dash-muted m-0 text-[14px]">The demo sends no alerts.</p>
      ) : mode !== "db" ? (
        <p className="dash-muted m-0 text-[14px]">Alerts are sent only by the server&apos;s copy.</p>
      ) : state === "unreadable" || state === null ? (
        <p role="alert" className="dash-err m-0">
          The alert settings could not be read. Reload the page; if it keeps failing, the database may need its latest migration.
        </p>
      ) : (
        <>
          <p className="dash-muted m-0 max-w-[60ch]">
            After each check, one email lists anything new: missed, overdue or incomplete check-ins, payments (one by bank when it starts, and a renewal charged to a lapsed or archived client, too), disputes and fraud warnings on a payment, each client deleted, paid-once terms ending within a week, new intakes, inbox
            problems, a client&apos;s Google sheet that is in the trash, shared too widely or can&apos;t be opened (looked at once a day), failed checkouts, offers, questions, intakes, Stripe updates or daily clean-ups on the website (each kind about 4 times a day at most), each sign-in, repeated sign-in attempts with the right password but a wrong code, and clients due for deletion under the privacy policy (each once, linked to Delete this person). It goes from the connected Google account to itself, never to a client. While alerts are off, new items are
            recorded but not sent; turning them off sends one last email that says so.
          </p>
          <p className="dash-muted m-0 max-w-[60ch]">
            Clients who become due for deletion while alerts are off are not emailed later, but they stay on the Pipeline&apos;s Due for deletion list.
          </p>
          <AlertsSwitchForm enabled={state.enabled} />
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            <li>
              <span className="dash-muted">Last sent:</span>{" "}
              {state.lastSentAt ? `${when(state.lastSentAt)} (${plural(state.lastSentCount, "item")})` : "never"}
            </li>
            {state.lastError ? (
              <li className="break-words">
                <span className="dash-muted">Last failure:</span> {when(state.lastError.at)}: {state.lastError.message}
              </li>
            ) : null}
          </ul>
          <SendTestAlertForm />
        </>
      )}
    </div>
  );
}

// Sign out everywhere: ends every session (sign-in lasts 12 hours), this browser's too.
function SessionsPanel() {
  return (
    <div id="sessions" className="dash-panel flex flex-col gap-3 p-5">
      <h2 className="m-0 text-[14px] font-semibold">Sessions</h2>
      {isDemo() ? (
        <p className="dash-muted m-0 text-[14px]">The demo has no sessions to end.</p>
      ) : (
        <>
          <p className="dash-muted m-0 max-w-[60ch]">
            A sign-in lasts 12 hours. Sign out everywhere ends every session on every device, this one too, so you sign in
            again here. Use it after losing a device or signing in somewhere you should not stay signed in.
          </p>
          <SignOutEverywhereForm />
        </>
      )}
    </div>
  );
}

async function Settings({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  await requireCoach();
  const db = await getDb();
  const params = await searchParams;
  let mode: GoogleMode;
  try {
    mode = isDemo() ? "demo" : googleStore();
  } catch {
    mode = "invalid";
  }
  const google = mode === "db" ? await getGoogleConnection(db).catch((): "unreadable" => "unreadable") : null;
  const result = connectResultText(params.google, params.missing);
  const current = await getImportSettings(db);
  // A failed read (say, before migration 0025 is applied) costs only this panel, not the import settings.
  const standardTexts = await getStandardTextDefaults(db).catch(() => null);
  const status = await getInboxStatus(db).catch(() => null);
  const alerts = mode === "db" ? await getAlertsState(db).catch((): "unreadable" => "unreadable") : null;
  const zones = Intl.supportedValuesOf("timeZone");

  return (
    <>
      <GooglePanel mode={mode} account={google} result={result} />

      <SheetLookPanel mode={mode} account={google} />

      <AlertsPanel mode={mode} state={alerts} />

      <SessionsPanel />

      <div className="dash-panel flex flex-col gap-4 p-5">
        <h2 className="m-0 text-[14px] font-semibold">Check-in import</h2>
        <p className="dash-muted m-0 max-w-[60ch]">
          Exports wait in the Check-in inbox until these are set.
        </p>
        {isDemo() ? <p className="dash-muted m-0 text-[13px]">The shared demo shows these settings but cannot save them.</p> : null}
        <ImportSettingsForm current={current} zones={zones} />
      </div>

      <div className="dash-panel flex flex-col gap-3 p-5">
        <h2 className="m-0 text-[14px] font-semibold">Check-in inbox</h2>
        {status ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            <li>
              <span className="dash-muted">State:</span> {STATE_LABEL[status.state] ?? status.state}
              {status.stoppedEarly ? " (the last pass stopped early)" : ""}
            </li>
            <li>
              <span className="dash-muted">Last checked:</span> {when(status.checkedAt)}; <span className="dash-muted">last without a problem:</span>{" "}
              {when(status.lastOkAt)}
            </li>
            <li>
              <span className="dash-muted">Last pass:</span> {status.imported} imported, {status.waiting} waiting, {status.otherFiles} other file
              {status.otherFiles === 1 ? "" : "s"} left alone
            </li>
          </ul>
        ) : (
          <p className="dash-muted m-0 text-[14px]">{mode === "db" ? "The inbox has not been checked yet." : "The importer has not run yet."}</p>
        )}
        {/* The server checks every 15 minutes; the local runner and its commands are not used there. */}
        {mode === "db" ? <CheckInboxNowForm /> : <ImporterCommands commands={[...COMMANDS, RENEW]} />}
      </div>

      <div className="dash-panel flex flex-col gap-4 p-5">
        <h2 className="m-0 text-[14px] font-semibold">Standard texts</h2>
        <p className="dash-muted m-0 max-w-[60ch]">
          New plans start from these. Existing clients keep theirs.
        </p>
        {standardTexts ? (
          <>
            {isDemo() ? <p className="dash-muted m-0 text-[13px]">The shared demo shows these texts but cannot save them.</p> : null}
            <StandardTextsDefaultsForm current={standardTexts} />
          </>
        ) : (
          <p role="alert" className="dash-err m-0">
            The standard texts could not be loaded. Reload the page; if it keeps failing, the database may need its latest migration.
          </p>
        )}
      </div>
    </>
  );
}

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <Link href="/app" className="dash-muted">
          Back to clients
        </Link>
        <h1 className="dash-display m-0 text-[34px] leading-[1.05]">Settings</h1>
        <Suspense fallback={<p className="dash-muted m-0">Loading</p>}>
          <Settings searchParams={searchParams} />
        </Suspense>
      </section>
    </div>
  );
}
