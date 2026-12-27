import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const clientStatus = pgEnum("client_status", [
  "applied",
  "approved",
  "paid",
  "plan_in_progress",
  "active",
  "lapsed",
  "archived",
]);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const clients = pgTable("clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  displayName: text("display_name").notNull(),
  email: text("email"),
  phone: text("phone"),
  /** IANA zone, e.g. America/New_York. Check-in days and deadlines are judged in this zone. */
  timezone: text("timezone").notNull(),
  startDate: date("start_date"),
  /** The competition or show date the client's sheet shows as "Show date"; null for none. */
  showDate: date("show_date"),
  status: clientStatus("status").notNull().default("applied"),
  billingLapsed: boolean("billing_lapsed").notNull().default(false),
  /** Google Drive file id of the client's draft/live sheet; null until created. */
  sheetFileId: text("sheet_file_id"),
  /** Set only when the coach presses Share. Null means the sheet is still private. */
  sheetSharedAt: timestamp("sheet_shared_at", { withTimezone: true }),
  /** The plan version last written to the sheet (made or updated); null for drafts made before this was recorded. */
  sheetPlanVersion: integer("sheet_plan_version"),
  /** When the app last wrote the plan to the sheet. */
  sheetWrittenAt: timestamp("sheet_written_at", { withTimezone: true }),
  /** When the Daily Tracker rows in `tracker_days` were read from the sheet (the read's start). */
  trackerReadAt: timestamp("tracker_read_at", { withTimezone: true }),
  /** How many tracker entries in that read were not usable numbers. */
  trackerIgnoredCells: integer("tracker_ignored_cells").notNull().default(0),
  /**
   * How far imported chat exports reach: check-ins up to here are known. The importer sets it to the later of the
   * export's last message time and the export's creation time, and never moves it backwards.
   */
  exportCoveredUntil: timestamp("export_covered_until", { withTimezone: true }),
  /** Import review items the coach has dismissed, by key, so the same item in the next export stays quiet. */
  reviewAcks: jsonb("review_acks").$type<string[]>().notNull().default([]),
  /** The questionnaire template this client's check-ins are filled with (its latest version); null for none. */
  questionnaireTemplateId: uuid("questionnaire_template_id").references(() => questionnaireTemplates.id, {
    onDelete: "set null",
  }),
  /** The client's name as it appears in WhatsApp chat exports; the importer matches senders against it. */
  whatsappName: text("whatsapp_name"),
  /**
   * The client's first Stripe customer, from a paid checkout or "Link to Stripe"; null until then. A later checkout's
   * customer never replaces it, only a Refresh from Stripe that finds this one deleted there.
   */
  stripeCustomerId: text("stripe_customer_id"),
  /** Client-local date the client has paid up to (inclusive); null when no payment is recorded. */
  paidThrough: date("paid_through"),
  /**
   * Client-local date the client last moved into lapsed or archived from another stage; means nothing at any other
   * stage (setClientStage clears it, but a payment moving a lapsed client to paid leaves it, as the site's role cannot
   * write it). The 12-month deletion list counts from the latest of this, paid_through and the last check-in.
   */
  coachingEndedOn: date("coaching_ended_on"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("clients_whatsapp_name_lower_uq").on(sql`lower(${t.whatsappName})`),
  // One file is one client's sheet; clients with no sheet (null) are many.
  uniqueIndex("clients_sheet_file_id_uq").on(t.sheetFileId),
  uniqueIndex("clients_stripe_customer_id_uq").on(t.stripeCustomerId),
]);

export const planVersions = pgTable(
  "plan_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** Full plan snapshot (targets, rotation, cardio, training) as of this version. */
    data: jsonb("data").notNull(),
    /** Check-in week from which this version applies, mirroring the workbook's "plan from week". */
    effectiveFromWeek: integer("effective_from_week"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("plan_versions_client_version_uq").on(t.clientId, t.version)],
);

export const planChanges = pgTable(
  "plan_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    planVersionId: uuid("plan_version_id")
      .notNull()
      .references(() => planVersions.id, { onDelete: "cascade" }),
    /** Dotted path of the changed field, e.g. targets.high.protein. */
    fieldPath: text("field_path").notNull(),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    /** The coach's own optional note on why. */
    reason: text("reason"),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("plan_changes_client_idx").on(t.clientId, t.changedAt)],
);

export const foods = pgTable(
  "foods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    category: text("category"),
    proteinPer100: doublePrecision("protein_per_100"),
    carbsPer100: doublePrecision("carbs_per_100"),
    fiberPer100: doublePrecision("fiber_per_100"),
    fatPer100: doublePrecision("fat_per_100"),
    sodiumMgPer100: doublePrecision("sodium_mg_per_100"),
    potassiumMgPer100: doublePrecision("potassium_mg_per_100"),
    gramsPerUnit: doublePrecision("grams_per_unit"),
    unitName: text("unit_name"),
    source: text("source"),
  },
  // Excel MATCH is case-insensitive, so names must be unique ignoring case.
  (t) => [uniqueIndex("foods_name_lower_uq").on(sql`lower(${t.name})`)],
);

/**
 * The workbook's ADDED SEASONING block: minerals per 1/4 tsp. The day-tab formulas read fixed cells, so
 * position matters: 0 is the salt (sodium used), 1 the salt substitute (potassium used).
 */
export const seasonings = pgTable("seasonings", {
  position: smallint("position").primaryKey(),
  name: text("name").notNull(),
  sodiumMgPerQuarterTsp: doublePrecision("sodium_mg_per_quarter_tsp"),
  potassiumMgPerQuarterTsp: doublePrecision("potassium_mg_per_quarter_tsp"),
  source: text("source"),
});

/** The workbook's TSP OPTIONS block (the ADDED SALT dropdown): box text to teaspoons, in sheet order. */
export const tspOptions = pgTable("tsp_options", {
  position: smallint("position").primaryKey(),
  label: text("label").notNull(),
  teaspoons: doublePrecision("teaspoons").notNull(),
});

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id"),
    /** Never put client PII or secrets here; ids and field names only. */
    meta: jsonb("meta"),
  },
  // The action index serves the coach alerts' look-back over payment rows (src/lib/alerts/collect.ts).
  (t) => [index("audit_log_entity_idx").on(t.entity, t.entityId, t.at), index("audit_log_action_at_idx").on(t.action, t.at)],
);

/**
 * What a client's hand-built sheet held before the app converted it in place (`ConversionBackup`,
 * src/lib/sheets/convert-apply.ts), saved before the conversion writes anything. Coach-only: the coach role appends
 * and reads them, never changes one (scripts/coach-role.sql), and the site's role has nothing. Deleting the client
 * deletes them.
 */
export const sheetBackups = pgTable(
  "sheet_backups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    kind: text("kind").notNull(),
    data: jsonb("data").notNull(),
  },
  (t) => [index("sheet_backups_client_idx").on(t.clientId), check("sheet_backups_kind_ck", sql`${t.kind} in ('convert')`)],
);

export const checkins = pgTable(
  "checkins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    /** Check-in week number for this client (1 = their first week). */
    week: integer("week").notNull(),
    /** The client's own message, exactly as sent. Never parsed or summarised. */
    body: text("body").notNull().default(""),
    avgWeightLb: doublePrecision("avg_weight_lb"),
    /** Set when the coach marks it reviewed. */
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    /** "manual" (entered in the app) or "import" (from a chat export). */
    source: text("source").notNull().default("manual"),
    /** Import only: the first photo's message fingerprint, stable across re-imports. */
    key: text("key"),
    /** Import only: the client-local due date the photos were sent on. */
    dueDate: date("due_date"),
    /** Import only: first and last photo send instants. */
    firstAt: timestamp("first_at", { withTimezone: true }),
    lastAt: timestamp("last_at", { withTimezone: true }),
  },
  (t) => [
    index("checkins_client_idx").on(t.clientId, t.receivedAt),
    uniqueIndex("checkins_client_key_uq").on(t.clientId, t.key),
    check("checkins_source_ck", sql`${t.source} in ('manual', 'import')`),
  ],
);

/** The client sheet's Daily Tracker as last read: one row per dated day, replaced whole by each read. Read-only copy; the sheet is the truth. */
export const trackerDays = pgTable(
  "tracker_days",
  {
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    /** The sheet's date for the day, YYYY-MM-DD. */
    date: date("date").notNull(),
    /** The sheet's week block, 1-52. */
    week: smallint("week").notNull(),
    weightLb: doublePrecision("weight_lb"),
    steps: doublePrecision("steps"),
    cardioMin: doublePrecision("cardio_min"),
  },
  (t) => [primaryKey({ columns: [t.clientId, t.date] }), check("tracker_days_week_ck", sql`${t.week} between 1 and 52`)],
);

/** Coach-only notes per check-in week (the old sheet's Coaching tab phase and notes columns). */
export const clientWeeks = pgTable(
  "client_weeks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    /** The app's week number, as the tracker weeks count them. */
    week: integer("week").notNull(),
    phase: text("phase"),
    notes: text("notes"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("client_weeks_client_week_uq").on(t.clientId, t.week),
    // No upper bound: the app's weeks run on past the sheet's 52 blocks.
    check("client_weeks_week_ck", sql`${t.week} >= 1`),
  ],
);

/**
 * One row of an old sheet's Coaching tab change log, imported as it was: the targets in force from `fromWeek` until
 * the next row or plan version. Plan versions saved in the app take over from these.
 */
export const importedPlanLog = pgTable(
  "imported_plan_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    fromWeek: integer("from_week").notNull(),
    /** The sheet row the entry came from: among rows starting the same week, the higher one is the later change. */
    position: integer("position").notNull(),
    highCals: doublePrecision("high_cals"),
    highDays: integer("high_days"),
    lowCals: doublePrecision("low_cals"),
    lowDays: integer("low_days"),
    refeedCals: doublePrecision("refeed_cals"),
    refeedDays: integer("refeed_days"),
    steps: doublePrecision("steps"),
    cardioSessions: integer("cardio_sessions"),
    minPerSession: doublePrecision("min_per_session"),
    whatChanged: text("what_changed"),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("imported_plan_log_client_idx").on(t.clientId, t.fromWeek),
    // A sheet row is imported once, so a re-import cannot duplicate it.
    uniqueIndex("imported_plan_log_client_position_uq").on(t.clientId, t.position),
    check("imported_plan_log_from_week_ck", sql`${t.fromWeek} >= 1`),
  ],
);

export const scheduleExceptions = pgTable(
  "schedule_exceptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    /** Client-local dates, YYYY-MM-DD. */
    originalDate: date("original_date").notNull(),
    newDate: date("new_date").notNull(),
    deadlineHour: smallint("deadline_hour"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("schedule_exceptions_client_original_uq").on(t.clientId, t.originalDate),
    // Two moved check-ins may not land on the same day.
    uniqueIndex("schedule_exceptions_client_new_uq").on(t.clientId, t.newDate),
  ],
);

/**
 * A client's check-in schedule from a date on. The rule in force on a day is the one with the latest
 * effective_from on or before it (the first rule also covers earlier days), so past check-ins keep the
 * schedule they were sent under.
 */
export const checkinSchedules = pgTable(
  "checkin_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    /** Client-local date, YYYY-MM-DD. */
    effectiveFrom: date("effective_from").notNull(),
    /** Check-in weekdays, 0 = Sunday ... 6 = Saturday; all seven for every day. */
    days: smallint("days").array().notNull(),
    /** One of `days`: the weekly day the client sheet's Plan O10 shows. */
    mainWeekday: smallint("main_weekday").notNull(),
    perDay: smallint("per_day").notNull().default(1),
    /** Photos further apart than this start a new check-in on the same day. */
    photoGapMinutes: integer("photo_gap_minutes").notNull().default(180),
    /** Client-local hour the first check-in of the day is due by. */
    deadlineHour: smallint("deadline_hour").notNull().default(12),
    /** Whether the main check-in day "starts" the new week or "ends" the week; weeks are built from this. */
    weekBoundary: text("week_boundary").$type<"starts" | "ends">().notNull().default("starts"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("checkin_schedules_client_from_uq").on(t.clientId, t.effectiveFrom),
    check("checkin_schedules_week_boundary_ck", sql`${t.weekBoundary} in ('starts', 'ends')`),
    check("checkin_schedules_per_day_ck", sql`${t.perDay} between 1 and 6`),
    check("checkin_schedules_deadline_hour_ck", sql`${t.deadlineHour} between 0 and 23`),
    check("checkin_schedules_photo_gap_ck", sql`${t.photoGapMinutes} between 15 and 720`),
    check("checkin_schedules_days_nonempty_ck", sql`cardinality(${t.days}) > 0`),
    check("checkin_schedules_days_range_ck", sql`${t.days} <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]`),
    check("checkin_schedules_main_in_days_ck", sql`${t.mainWeekday} = ANY(${t.days})`),
  ],
);

export const applicationStatus = pgEnum("application_status", ["new", "reviewed", "archived", "declined", "converted"]);

/** Public coaching applications. An applicant is not a client until the coach converts or links one. */
export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    /** IANA zone, checked on submit. */
    timezone: text("timezone").notNull(),
    goal: text("goal").notNull(),
    experience: text("experience").notNull(),
    trainingDays: smallint("training_days").notNull(),
    notes: text("notes"),
    status: applicationStatus("status").notNull().default("new"),
    /** The client this application became (converted) or was linked to; null until then. */
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    /** The coach's private note, at most 2000 characters. Shown only in the coach app. */
    coachNote: text("coach_note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("applications_status_idx").on(t.status, t.createdAt),
    check("applications_coach_note_len_ck", sql`char_length(${t.coachNote}) <= 2000`),
  ],
);

/**
 * Small coach-editable settings, one JSON value per key (the public prices, and coach-only keys such as the check-in
 * import settings). The public site's role holds no grant on it and reads the prices only through site_pricing
 * (drizzle/0026_site_pricing.sql).
 */
export const siteSettings = pgTable("site_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Coach-only settings, one JSON value per key (for example the standard texts new plans start from). Kept apart from
 * site_settings, whose pricing row the public site's role reads through site_pricing (scripts/site-role.sql);
 * site_public holds no grant on either table.
 */
export const coachSettings = pgTable("coach_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Failed sign-in attempts in fixed windows (src/lib/auth/rate-limit.ts): one row per client, keyed by an HMAC of its
 * address (never the address), and one "global" row for all clients together. Shared by every server instance.
 */
export const authThrottle = pgTable(
  "auth_throttle",
  {
    key: text("key").primaryKey(),
    failures: integer("failures").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  },
  (t) => [index("auth_throttle_window_start_idx").on(t.windowStart)],
);

/** The last TOTP step accepted at sign-in, so a code works once across every server instance (src/lib/auth/totp-replay.ts). */
export const authTotp = pgTable("auth_totp", {
  id: text("id").primaryKey(),
  lastStep: integer("last_step").notNull(),
});

/**
 * The coach alerts already emailed (src/lib/alerts/run.ts), one row per item key (for example `intake:<id>`), so an
 * item is sent once. Keys hold ids and dates only, never a name. Check-in, audit-row (payments, sign-ins, site
 * failures), ending-plan and ended inbox-problem keys older than 180 days are pruned; intake and wrong-code keys are
 * kept; retention, question and waitlist keys are kept until the client, question or checkout row is gone.
 */
export const coachAlertsSent = pgTable(
  "coach_alerts_sent",
  {
    key: text("key").primaryKey(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("coach_alerts_sent_sent_at_idx").on(t.sentAt)],
);

/**
 * Questions visitors send from /ask (src/app/ask/actions.ts), listed on the coach's Questions page. Nothing is ever sent
 * to the asker; the coach replies by email himself. The hosted site's role may insert the name, email, question and call
 * times only, never read them back, and deletes only ones over 12 months old, through site_purge_questions
 * (drizzle/0031_questions.sql), whatever cut-off it passes. Deleted 12 months after they arrive
 * (src/lib/questions/store.ts).
 */
export const questions = pgTable(
  "questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    /** The question, at most 2000 characters. */
    body: text("body").notNull(),
    /** When the asker is free for a free call they ticked for, at most 2000 characters; null when they asked for none. */
    callTimes: text("call_times"),
    createdAt: createdAt(),
    /** When the coach marked it answered; null while it is new. */
    answeredAt: timestamp("answered_at", { withTimezone: true }),
  },
  (t) => [
    index("questions_created_at_idx").on(t.createdAt),
    check("questions_body_len_ck", sql`char_length(${t.body}) <= 2000`),
    check("questions_call_times_len_ck", sql`char_length(${t.callTimes}) <= 2000`),
  ],
);

/** The coach's questionnaire templates (e.g. standard and prep). The questions live in versions. */
export const questionnaireTemplates = pgTable(
  "questionnaire_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("questionnaire_templates_name_lower_uq").on(sql`lower(${t.name})`)],
);

/**
 * One saved set of questions. Versions are never changed after they are written, so a check-in filled with a
 * version keeps reading the same questions after the template is edited.
 */
export const questionnaireTemplateVersions = pgTable(
  "questionnaire_template_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => questionnaireTemplates.id, { onDelete: "restrict" }),
    version: integer("version").notNull(),
    /** Ordered QuestionField[] (src/lib/checkins/questionnaire.ts). */
    fields: jsonb("fields").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("questionnaire_template_versions_uq").on(t.templateId, t.version),
    check("questionnaire_template_versions_version_ck", sql`${t.version} >= 1`),
  ],
);

/** Photos in the private photo store (src/lib/photos/store.ts), keyed by the SHA-256 of the bytes as received. */
export const photos = pgTable(
  "photos",
  {
    sha256: text("sha256").primaryKey(),
    ext: text("ext").$type<"jpg" | "png">().notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** Hashes of the stored files as last written; a re-import after a sharp upgrade may change them. */
    fileSha256: text("file_sha256").notNull(),
    fileBytes: integer("file_bytes").notNull(),
    viewSha256: text("view_sha256").notNull(),
    viewWidth: integer("view_width").notNull(),
    viewHeight: integer("view_height").notNull(),
    method: text("method").$type<"lossless" | "reencoded">().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("photos_ext_ck", sql`${t.ext} in ('jpg', 'png')`),
    check("photos_method_ck", sql`${t.method} in ('lossless', 'reencoded')`),
  ],
);

/**
 * One kept message from a client's chat export: a check-in photo, a questionnaire, or a held off-day item.
 * A message in a check-in has `checkin_id`; one in the holding tray has none. Placement is set once (by the
 * importer or the coach) and never changed by a later import.
 */
export const checkinMessages = pgTable(
  "checkin_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    /**
     * From the export parser, or for a questionnaire sent as a photo's caption the photo's plus a suffix
     * (`splitCaptionQuestionnaires`). Stable across overlapping exports and text edits.
     */
    fingerprint: text("fingerprint").notNull(),
    /** Null: in the holding tray. */
    checkinId: uuid("checkin_id").references(() => checkins.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    /** Phone-local wall time as written in the export. */
    wallTime: text("wall_time").notNull(),
    timeFlag: text("time_flag"),
    /** The message text exactly as sent (as of the latest export). Never interpreted. */
    text: text("text").notNull(),
    edited: boolean("edited").notNull().default(false),
    /** The last message time of the export that last wrote `text`; only a later export may change it. */
    textAsOf: timestamp("text_as_of", { withTimezone: true }).notNull(),
    attachmentName: text("attachment_name"),
    photoSha256: text("photo_sha256").references(() => photos.sha256),
    /** Why the photo is not stored (e.g. missing_from_zip, or the photo store's reason). */
    photoProblem: text("photo_problem"),
    /** Order inside its check-in. */
    position: integer("position"),
    trayReason: text("tray_reason"),
    trayState: text("tray_state"),
    placedBy: text("placed_by").notNull().default("import"),
    /** The template version a questionnaire was filled with; later imports re-fill with this same version. */
    questionnaireVersionId: uuid("questionnaire_version_id").references(() => questionnaireTemplateVersions.id, {
      onDelete: "restrict",
    }),
    /** FillResult from fillQuestionnaire (fields, preamble, matched). */
    fields: jsonb("fields"),
    /** The coach's typed answers by field key. Written by the dashboard only; the importer never touches it. */
    coachFields: jsonb("coach_fields").notNull().default({}),
    /** The pose number the coach gave this photo; null keeps it in send order. Written by the dashboard only. */
    pose: integer("pose"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("checkin_messages_client_fingerprint_uq").on(t.clientId, t.fingerprint),
    index("checkin_messages_checkin_idx").on(t.checkinId),
    check("checkin_messages_kind_ck", sql`${t.kind} in ('photo', 'questionnaire')`),
    check("checkin_messages_time_flag_ck", sql`${t.timeFlag} in ('repeated_hour', 'skipped_hour', 'out_of_order')`),
    check("checkin_messages_tray_reason_ck", sql`${t.trayReason} in ('off_day', 'questionnaire_without_photos')`),
    check("checkin_messages_tray_state_ck", sql`${t.trayState} in ('held', 'attached', 'dismissed')`),
    check("checkin_messages_placed_by_ck", sql`${t.placedBy} in ('import', 'coach')`),
    check("checkin_messages_pose_ck", sql`${t.pose} > 0`),
  ],
);

/** One run of the importer over one export zip, whatever the outcome. */
export const checkinImports = pgTable(
  "checkin_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The caller's label for the zip (e.g. a Drive file id). */
    source: text("source").notNull(),
    zipSha256: text("zip_sha256").notNull(),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    status: text("status").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
    exportLastMessageAt: timestamp("export_last_message_at", { withTimezone: true }),
    /** How far this export covers the chat (later of its last message and exportedAt); null when it cannot say. */
    coveredUntil: timestamp("covered_until", { withTimezone: true }),
    counts: jsonb("counts").notNull().default({}),
    /** Review items from sorting, plus photo problems and unmatched senders. */
    review: jsonb("review").notNull().default([]),
    error: text("error"),
  },
  (t) => [
    index("checkin_imports_client_idx").on(t.clientId, t.startedAt),
    check("checkin_imports_status_ck", sql`${t.status} in ('imported', 'needs_client', 'failed')`),
  ],
);

/**
 * The details a visitor typed on /checkout before going to Stripe, one row per attempt. The price is worked out on the
 * server from the saved pricing. The webhook marks the row paid; nothing else trusts it as a payment. A row whose
 * session completed with a payment still settling (a bank debit, for one) is pending until Stripe reports it paid or
 * failed. A row never paid is deleted: an open one when its session expires or after 48 hours, a pending one when its
 * payment fails or after 30 days. Paid rows stay until "Delete this person" (src/lib/people/delete.ts) deletes the
 * person's checkouts, whatever their status; the payments themselves are kept, unlinked. While the coach's spots are
 * full (site_capacity, drizzle/0033_offer_spot.sql) the form saves a waitlist row instead, with no Stripe session: it
 * waits, with its intake, for the coach to offer a spot, and is deleted 24 hours after joining without an intake, or
 * 12 months after joining (never while its offer is live or it is paying). Offered a spot, its pay link stores a
 * session on it (drizzle/0033_offer_spot.sql); it then becomes pending or paid as any checkout, but an expired session
 * or a failed payment puts it back on the waitlist instead of deleting it.
 */
export const checkouts = pgTable(
  "checkouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone").notNull(),
    /** IANA zone, checked on submit. */
    timezone: text("timezone").notNull(),
    /**
     * "monthly" for a 1 month term that renews, else "upfront", even for a 3 or 6 month term that renews (the check below
     * allows monthly for 1 month only). Whether it renews is the Stripe session's mode, and the payment's `kind` once paid.
     */
    plan: text("plan").$type<"monthly" | "upfront">().notNull(),
    /** The term's length: 1, 3 or 6 (other lengths in rows from before 21 Dec 2026). */
    months: smallint("months").notNull(),
    /** What we asked Stripe to charge for the whole term. */
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    /** Set once Stripe has made the Checkout Session. */
    stripeSessionId: text("stripe_session_id"),
    /** The customer and (when it renews) subscription Stripe made for this checkout; set when it is paid. */
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    status: text("status").$type<"open" | "pending" | "paid" | "waitlist">().notNull().default("open"),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /**
     * SHA-256 (hex) of the one-time token in the payer's /intake link (src/lib/intake/token.ts); the token itself is
     * never stored. Re-minting a link replaces it, so the old link stops working.
     */
    intakeTokenHash: text("intake_token_hash"),
    /**
     * When the intake link's token was made: the checkout's insert, or the coach's last "New intake link". An unused
     * link stops working INTAKE_LINK_TTL_MS after this (src/lib/intake/submit.ts).
     */
    intakeTokenAt: timestamp("intake_token_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Whether this payer is asked for the intake form, decided once (src/lib/intake/submit.ts, intakeNeededFor) when
     * the checkout first becomes pending or paid, so a later stage change cannot hide or show the form. Null: not
     * decided yet (an open checkout, or one from before this column), and readers decide it then.
     */
    intakeNeeded: boolean("intake_needed"),
    /**
     * When the row joined the waitlist (the site was full when the form was sent); null for a row that went straight to
     * payment. Set at insert and never cleared, so the row's origin is known after it is offered a spot and paid.
     */
    waitlistedAt: timestamp("waitlisted_at", { withTimezone: true }),
    /**
     * SHA-256 (hex) of the token in the coach's "Offer a spot" pay link, and when that offer was made; an offer is live
     * for 14 days. The hosted site's role cannot read either (scripts/site-role.sql).
     */
    offerTokenHash: text("offer_token_hash"),
    offeredAt: timestamp("offered_at", { withTimezone: true }),
    /**
     * When the Stripe session in `stripe_session_id` was made for a waitlist entry's offer (the pay link's Pay button);
     * null while it has none, and for a row that went straight to payment (its session is as old as the row). The
     * webhook and the unpaid-checkout purge measure such a row's payment from this, not from when it joined.
     */
    sessionStartedAt: timestamp("session_started_at", { withTimezone: true }),
    /**
     * The day this client's coaching starts, client-local, as the coach typed it (saveStartDate,
     * src/lib/billing/start-date.ts); the paid time counts from it. Null until he types one: nothing works it out, and
     * it is never shown or sent to the client.
     */
    startsOn: date("starts_on"),
    /** When Stripe's next charge was found or set to follow `startsOn` (moveRenewal, src/lib/billing/move-renewal.ts); null while it waits. */
    renewalMovedAt: timestamp("renewal_moved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("checkouts_stripe_session_id_uq").on(t.stripeSessionId),
    uniqueIndex("checkouts_offer_token_hash_uq").on(t.offerTokenHash),
    uniqueIndex("checkouts_intake_token_hash_uq").on(t.intakeTokenHash),
    // One subscription per checkout; invoice events find their checkout by it.
    uniqueIndex("checkouts_stripe_subscription_id_uq").on(t.stripeSubscriptionId),
    // The purge of unpaid rows looks for old open ones, and much older pending ones.
    index("checkouts_open_created_idx").on(t.createdAt).where(sql`${t.status} = 'open'`),
    index("checkouts_pending_created_idx").on(t.createdAt).where(sql`${t.status} = 'pending'`),
    check("checkouts_plan_ck", sql`${t.plan} in ('monthly', 'upfront')`),
    // The waitlist, in the order it joined; also what site_capacity and the waitlist purge read.
    index("checkouts_waitlist_idx").on(t.waitlistedAt).where(sql`${t.status} = 'waitlist'`),
    check("checkouts_status_ck", sql`${t.status} in ('open', 'pending', 'paid', 'waitlist')`),
    check("checkouts_waitlist_ck", sql`${t.status} <> 'waitlist' or ${t.waitlistedAt} is not null`),
    // From when the coach set the upfront lengths; the terms on sale now (TERMS in src/lib/site/pricing.ts) all fit.
    check("checkouts_months_ck", sql`${t.months} between 1 and 48 and (${t.plan} = 'upfront' or ${t.months} = 1)`),
    check("checkouts_amount_ck", sql`${t.amountCents} > 0`),
  ],
);

/**
 * One row per successful charge, as Stripe reported it. Financial records, kept as tax law requires: deleting a client
 * ("Delete this person") sets `client_id` to null, so the amount, dates and Stripe ids stay with nothing about the person.
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Null once the client was deleted: the payment is kept, unlinked. */
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    /** The Stripe object the money came through (an invoice for a plan that renews, a payment intent for one paid once). */
    stripeObjectId: text("stripe_object_id").notNull(),
    /** "monthly": paid through a subscription, which renews every `months`; "upfront": paid once. */
    kind: text("kind").$type<"monthly" | "upfront">().notNull(),
    /** Stripe's amount after any promotion code, in the currency's smallest unit. */
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    /** The subscription a renewing plan's payment belongs to; invoice events find the client by it. */
    stripeSubscriptionId: text("stripe_subscription_id"),
    /** When Stripe says the payment happened (the event's time). */
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
    /**
     * When the webhook recorded it, which the "new payments" notice compares: a late or retried event can carry an
     * older paidAt than a payment the coach has already seen. Written from the app's clock, in whole milliseconds, so
     * the value the Pipeline page reads back compares equal.
     */
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    /** Client-local date this payment covers up to (inclusive). */
    paidThrough: date("paid_through").notNull(),
    /**
     * checkout: a sign-up paid through our checkout; renewal: a later subscription invoice; linked: read from Stripe when
     * the coach linked a client to their Stripe history (src/lib/billing/link.ts). The "new payments" notice counts
     * sign-ups only.
     */
    // Every insert path must set source explicitly; the default only backfills rows from before this column.
    source: text("source").$type<"checkout" | "renewal" | "linked">().notNull().default("checkout"),
    /** The months the payment covers; null for a renewing plan's payments from before 21 Dec 2026 (all monthly) and rows from before this column. */
    months: smallint("months"),
  },
  (t) => [
    uniqueIndex("payments_stripe_object_id_uq").on(t.stripeObjectId),
    index("payments_client_idx").on(t.clientId, t.paidAt),
    index("payments_recorded_at_idx").on(t.recordedAt),
    index("payments_stripe_subscription_id_idx").on(t.stripeSubscriptionId),
    check("payments_kind_ck", sql`${t.kind} in ('monthly', 'upfront')`),
    check("payments_amount_ck", sql`${t.amountCents} >= 0`),
    check("payments_source_ck", sql`${t.source} in ('checkout', 'renewal', 'linked')`),
    check("payments_months_ck", sql`${t.months} is null or ${t.months} between 1 and 48`),
  ],
);

/**
 * The state of each Stripe subscription a client has had, from its `customer.subscription.*` events. A row per
 * subscription, so an old subscription ending never marks a newer one ended. No row means nothing has been heard since
 * checkout, which counts as active. The client's current subscription is the one its latest payment belongs to.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    stripeSubscriptionId: text("stripe_subscription_id").primaryKey(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    /**
     * active; cancelling (set to end, on endsOn); past_due (a renewal failed, Stripe retries it); unpaid (Stripe's
     * retries are over and it is still not paid); ended.
     */
    status: text("status").$type<"active" | "cancelling" | "past_due" | "unpaid" | "ended">().notNull(),
    /** Client-local date the subscription ends or ended on; null while active. */
    endsOn: date("ends_on"),
    /** Stripe's time for the latest event applied to this row; an older event arriving late changes nothing. */
    eventAt: timestamp("event_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("subscriptions_client_idx").on(t.clientId),
    check("subscriptions_status_ck", sql`${t.status} in ('active', 'cancelling', 'past_due', 'unpaid', 'ended')`),
  ],
);

/**
 * Stripe events already handled, so a repeated delivery changes nothing. Two other things that must be recorded once are
 * claimed here under ids no Stripe event has: a paid session whose checkout is gone (src/lib/billing/events.ts) and a
 * failure on the public site (`site.failed:<kind>:<window>`, src/lib/log/site-failure.ts).
 */
export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A payer's intake form and signed health waiver, one per checkout, sent from /intake (src/lib/intake/submit.ts).
 * Deleting the checkout (a failed bank payment, Delete this person) or the client deletes it. The hosted site's role can
 * write it but never read the answers or the signature (scripts/site-role.sql).
 */
export const intakes = pgTable(
  "intakes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => checkouts.id, { onDelete: "cascade" }),
    /** Null until the checkout is paid (a bank payment still settling). */
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "cascade" }),
    /** The question set's version (src/lib/intake/questions.ts). */
    formVersion: smallint("form_version").notNull(),
    /** Answers by question id, as validated for `formVersion`. */
    answers: jsonb("answers").$type<Record<string, string | string[]>>().notNull(),
    /** The check-in day asked for, 0 = Sunday ... 6 = Saturday, as in checkin_schedules. */
    checkinWeekday: smallint("checkin_weekday").notNull(),
    waiverVersion: smallint("waiver_version").notNull(),
    /** SHA-256 (hex) of the exact waiver text shown and signed. */
    waiverSha256: text("waiver_sha256").notNull(),
    /** The full name typed to sign. */
    signedName: text("signed_name").notNull(),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    /** When the coach marked it read; null is new to the coach. */
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("intakes_checkout_id_uq").on(t.checkoutId),
    index("intakes_client_idx").on(t.clientId),
    check("intakes_checkin_weekday_ck", sql`${t.checkinWeekday} between 0 and 6`),
  ],
);
