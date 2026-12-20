import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { getCheckinView } from "../lib/checkins/checkin-view";
import { DEMO_NOW } from "../lib/demo";
import { listPipeline } from "../lib/applications/store";
import { countOnboarding, getClientDetail, listClients, listExerciseNames, listSupplementNames } from "../lib/dashboard/queries";
import { MASTER_STANDARD_TEXTS } from "../lib/plan/standard-texts-master";
import { DIETS, withDefaults } from "../lib/plan/types";
import { validatePlan } from "../lib/plan/validate";
import { applyMigrations } from "./migrate-sql";
import { seedDemo, withStableIds } from "./seed-demo";
import * as schema from "./schema";
import { testPg } from "./test-pg";

let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  await seedDemo(db);
});

describe("seedDemo", () => {
  it("puts each fake client in a different check-in state at the frozen demo clock", async () => {
    const list = await listClients(db, DEMO_NOW);
    const byName = Object.fromEntries(list.map((c) => [c.name, c.status.display]));
    expect(byName).toEqual({
      "Dana Whitfield": "overdue",
      "Marcus Odell": "to_review",
      "Tom Alvarez": "off_schedule",
      "Priya Nair": "due",
      "Elena Brandt": "done",
    });
  });

  it("orders clients by what needs attention first", async () => {
    const list = await listClients(db, DEMO_NOW);
    expect(list.map((c) => c.name)).toEqual(["Dana Whitfield", "Marcus Odell", "Tom Alvarez", "Priya Nair", "Elena Brandt"]);
  });

  it("gives every client tracker weeks of 3-7 weigh-ins, except a partly logged latest one", async () => {
    for (const { id } of await listClients(db, DEMO_NOW)) {
      const detail = await getClientDetail(db, id, DEMO_NOW);
      const weeks = detail?.tracker.weeks ?? [];
      expect(weeks.length).toBeGreaterThanOrEqual(3);
      for (const w of weeks.slice(0, -1)) {
        expect(w.weighIns).toBeGreaterThanOrEqual(3);
        expect(w.weighIns).toBeLessThanOrEqual(7);
      }
      expect(detail?.tracker.readAt).not.toBeNull();
      expect(detail?.tracker.days.every((d) => d.date <= "2026-10-27" || (d.weightLb === null && d.steps === null && d.cardioMin === null))).toBe(true);
    }
  });

  it("reviews the week before the latest check-in", async () => {
    const marcus = (await listClients(db, DEMO_NOW)).find((c) => c.name === "Marcus Odell");
    const detail = await getClientDetail(db, marcus?.id ?? "", DEMO_NOW);
    expect(detail?.tracker.reviewed).toMatchObject({ week: 8, firstDate: "2026-10-19", lastDate: "2026-10-25", stepGoal: 9000, cardioTarget: 150 });
    expect(detail?.tracker.reviewed?.avgWeight).toBeCloseTo(190.3, 0);
    const view = await getCheckinView(db, marcus?.id ?? "", detail?.latest?.id ?? "", null);
    expect(view?.reviewed?.week).toBe(8);
  });

  it("gives the Pipeline a new applicant and a converted one whose plan is in progress", async () => {
    const p = await listPipeline(db, DEMO_NOW);
    expect(p.applied.map((a) => a.status)).toEqual(["new"]);
    const onboarding = p.clients.filter((c) => c.status === "plan_in_progress");
    expect(onboarding).toHaveLength(1);
    const [converted] = await db.select().from(schema.applications).where(eq(schema.applications.status, "converted"));
    expect(converted.clientId).toBe(onboarding[0].id);
    expect(await countOnboarding(db)).toBe(1);
  });

  it("is idempotent", async () => {
    await seedDemo(db);
    expect((await listClients(db, DEMO_NOW)).length).toBe(5);
  });

  // Last: it adds plan versions of its own.
  it("gives each plan a made-up programme the app manages, and suggests every exercise name of the latest plans once", async () => {
    const planned: string[] = [];
    for (const { id } of await listClients(db, DEMO_NOW)) {
      const detail = await getClientDetail(db, id, DEMO_NOW);
      if (!detail?.plan) continue;
      planned.push(id);
      const { training } = detail.plan;
      expect(training.managed).toBe(true);
      expect([training.days.mon.session, training.days.mon.exercises[0].name, training.days.sat.exercises[0].name]).toEqual(["Upper A", "Bench press", "Deadlift"]);
      // The rotation's rest days hold no exercise.
      expect([...training.days.thu.exercises, ...training.days.sun.exercises].every((e) => e.name === "")).toBe(true);
    }
    expect(planned.length).toBeGreaterThan(0);
    const names = await listExerciseNames(db);
    expect(names).toHaveLength(21);
    expect(names.filter((n) => n === "Lateral raise")).toHaveLength(1);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));

    // Only a client's latest version counts, and a name that differs only in capitals is not offered twice.
    const [latest] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, planned[0])).orderBy(desc(schema.planVersions.version)).limit(1);
    const older = withDefaults(latest.data);
    older.training.days.sun.exercises[0].name = "Old lift";
    const newer = withDefaults(latest.data);
    newer.training.days.sun.exercises[0].name = "Test sled push";
    newer.training.days.sun.exercises[1].name = "bench PRESS";
    await db.insert(schema.planVersions).values([
      { clientId: planned[0], version: 0, data: older },
      { clientId: planned[0], version: latest.version + 1, data: newer },
    ]);
    const after = await listExerciseNames(db);
    expect(after).toHaveLength(22);
    expect(after).toContain("Test sled push");
    expect(after).not.toContain("Old lift");
    expect(after.filter((n) => n.toLowerCase() === "bench press")).toHaveLength(1);
  });

  it("gives each plan made-up day-tab notes and water the app manages, which pass the editor's validation", async () => {
    let planned = 0;
    for (const { id } of await listClients(db, DEMO_NOW)) {
      const detail = await getClientDetail(db, id, DEMO_NOW);
      if (!detail?.plan) continue;
      planned++;
      const { dayNotes } = detail.plan;
      expect(dayNotes.managed).toBe(true);
      expect(dayNotes.sensitivities).toBe("No shellfish. Lactose: small amounts are fine.");
      for (const diet of DIETS) {
        expect(dayNotes.meals[diet].map((m) => m.water)).toEqual([0.5, 0.75, 1, 0.5, null, null, null, null]);
        expect(dayNotes.meals[diet][0].notes).toBe("Eat within an hour of waking");
        expect(dayNotes.meals[diet][3].notes).toBe("");
        // Every note and water sits in a meal the day uses.
        expect(detail.plan.targets[diet].meals).toBeGreaterThanOrEqual(4);
      }
      expect(validatePlan(detail.plan)).toMatchObject({ ok: true, plan: { dayNotes } });
    }
    expect(planned).toBeGreaterThan(0);
  });

  it("gives each plan made-up Dashboard details the app manages, which pass the editor's validation on the demo date", async () => {
    let planned = 0;
    for (const { id } of await listClients(db, DEMO_NOW)) {
      const detail = await getClientDetail(db, id, DEMO_NOW);
      if (!detail?.plan) continue;
      planned++;
      const { dashboard } = detail.plan;
      expect(dashboard).toMatchObject({ managed: true, dob: "1995-06-14", heightFt: 5, heightIn: 9.5, prevStageWeight: 174.2, endDate: "2027-04-03", division: "Demo classic division" });
      expect(dashboard.keyDates.map((k) => k.event)).toEqual(["Progress photos", "Diet break week", "", "Peak week starts", "Posing practice with a coach", ""]);
      expect(dashboard.keyDates[4].date).toBeNull();
      expect(dashboard.freeMeal).toEqual({ high: "Saturday dinner", low: "", refeed: "Pizza night" });
      expect(validatePlan(detail.plan, { today: "2026-10-26" })).toMatchObject({ ok: true, plan: { dashboard } });
    }
    expect(planned).toBeGreaterThan(0);
  });

  it("gives each plan the master's standard texts, managed by the app, which pass the editor's validation", async () => {
    let planned = 0;
    for (const { id } of await listClients(db, DEMO_NOW)) {
      const detail = await getClientDetail(db, id, DEMO_NOW);
      if (!detail?.plan) continue;
      planned++;
      const { standardTexts } = detail.plan;
      expect(standardTexts).toEqual({ managed: true, ...MASTER_STANDARD_TEXTS });
      expect(validatePlan(detail.plan, { today: "2026-10-26" })).toMatchObject({ ok: true, plan: { standardTexts } });
    }
    expect(planned).toBeGreaterThan(0);
  });

  // Last as well: it adds plan versions of its own.
  it("gives each plan a made-up supplement list the app manages, and suggests every supplement name of the latest plans once", async () => {
    const planned: string[] = [];
    for (const { id } of await listClients(db, DEMO_NOW)) {
      const detail = await getClientDetail(db, id, DEMO_NOW);
      if (!detail?.plan) continue;
      planned.push(id);
      const { supplements } = detail.plan;
      expect(supplements.managed).toBe(true);
      expect(supplements.rows.map((r) => r.name).slice(0, 6)).toEqual(["Creatine monohydrate", "Vitamin D3", "Fish oil", "", "Magnesium glycinate", ""]);
      expect(supplements.rows[2].link).toBe("https://example.com/fish-oil");
      // The plan as seeded passes the editor's validation, the list included.
      expect(validatePlan(detail.plan)).toMatchObject({ ok: true, plan: { supplements } });
    }
    expect(planned.length).toBeGreaterThan(0);
    expect(await listSupplementNames(db)).toEqual(["Creatine monohydrate", "Fish oil", "Magnesium glycinate", "Vitamin D3"]);

    // Only a client's latest version counts, and a name that differs only in capitals is not offered twice.
    const [latest] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, planned[0])).orderBy(desc(schema.planVersions.version)).limit(1);
    const older = withDefaults(latest.data);
    older.supplements.rows[14].name = "Old powder";
    const newer = withDefaults(latest.data);
    newer.supplements.rows[3].name = "Test electrolytes";
    newer.supplements.rows[14].name = "fish OIL";
    await db.insert(schema.planVersions).values([
      { clientId: planned[0], version: -1, data: older },
      { clientId: planned[0], version: latest.version + 1, data: newer },
    ]);
    expect(await listSupplementNames(db)).toEqual(["Creatine monohydrate", "Fish oil", "Magnesium glycinate", "Test electrolytes", "Vitamin D3"]);
  });
});

describe("withStableIds", () => {
  async function seeded() {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    const fresh = drizzle(pg, { schema });
    await withStableIds(pg, () => seedDemo(fresh));
    return pg;
  }
  // Every table's uuid ids, so a table whose ids come from somewhere else (a JS default, another function) fails here.
  async function allIds(pg: Awaited<ReturnType<typeof seeded>>) {
    const { rows: tables } = await pg.query<{ t: string }>(
      "select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'id' and data_type = 'uuid' order by 1",
    );
    const out: Record<string, string[]> = {};
    for (const { t } of tables) out[t] = (await pg.query<{ id: string }>(`select id from public."${t}" order by id`)).rows.map((r) => r.id);
    return out;
  }
  const clientsIdDefault = async (pg: Awaited<ReturnType<typeof seeded>>) =>
    (await pg.query<{ d: string | null }>(
      "select column_default as d from information_schema.columns where table_schema = 'public' and table_name = 'clients' and column_name = 'id'",
    )).rows[0].d;

  it("gives two separately seeded databases the same ids in every table, then puts the random defaults back", async () => {
    const a = await seeded();
    const b = await seeded();
    const first = await allIds(a);
    expect(first.clients).toHaveLength(6); // the five on the dashboard, plus one still onboarding
    expect(first.checkins.length).toBeGreaterThan(0);
    expect(await allIds(b)).toEqual(first);
    expect(await clientsIdDefault(a)).toBe("gen_random_uuid()");
  });

  it("rethrows a failed seed's error and still puts the random defaults back", async () => {
    const fail = async () => { throw new Error("seed broke"); };
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    await expect(withStableIds(pg, fail)).rejects.toThrow("seed broke");
    expect(await clientsIdDefault(pg)).toBe("gen_random_uuid()");
  });
});
