/**
 * Adds one clearly fictional client with a saved plan to a LOCAL Postgres, so the real-storage paths
 * (Make draft, Update sheet, check-in import) can be tried without real client data. Usage:
 *   DATABASE_URL="$(scripts/local-db.sh url)" npx tsx scripts/seed-local-client.ts
 * Refuses any database that is not on this machine. Run the food-bank import first: the plan uses the
 * first foods of each category in the imported bank. Does nothing if the fake client already exists.
 */
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { checkinSchedules, foods, clients, tspOptions } from "../src/db/schema";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { buildFoodBank } from "../src/lib/nutrition/calc";
import { savePlan } from "../src/lib/plan/save";
import { dayTotals } from "../src/lib/plan/totals";
import { DIETS, type Slot, emptyPlan } from "../src/lib/plan/types";
import { printableError } from "../src/lib/sheets/google-api";

export const FAKE_CLIENT_NAME = "Test Client (fictional)";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") throw new Error(`refusing a non-local database (${host})`);

  const sql = postgres(url, { max: 1 });
  const db = drizzle(sql, { schema }) as unknown as Db;
  try {
    const existing = await db.select({ id: clients.id }).from(clients).where(eq(clients.displayName, FAKE_CLIENT_NAME));
    if (existing.length) {
      console.log(`already there: ${FAKE_CLIENT_NAME} (${existing[0].id})`);
      return;
    }
    const bankRows = await db.select().from(foods).orderBy(asc(foods.name));
    if (!bankRows.length) throw new Error("the food bank is empty; run scripts/import-food-bank.ts --write first");
    const bank = buildFoodBank(bankRows);
    const firstOf = (category: string, skip = 0) => bankRows.filter((f) => f.category === category)[skip];
    const [tsp] = await db.select().from(tspOptions).orderBy(asc(tspOptions.position)).limit(1);

    const amountFor = (f: (typeof bankRows)[number], grams: number) => (f.gramsPerUnit ? 1 : grams);
    const plan = emptyPlan();
    const menu: [Slot, string, number, number][] = [
      ["carb1", "carb", 0, 80],
      ["protein1", "protein", 0, 180],
      ["fat1", "fat", 0, 10],
      ["veg", "veg", 0, 150],
      ["fruit", "fruit", 0, 100],
    ];
    for (const d of DIETS) {
      const meals = d === "low" ? 4 : 5;
      plan.targets[d].meals = meals;
      for (let i = 0; i < meals; i++) {
        for (const [slot, category, skip, grams] of menu) {
          const f = firstOf(category, (skip + i) % Math.max(1, bankRows.filter((x) => x.category === category).length));
          if (!f) continue;
          if (slot === "fruit" && i % 2) continue;
          const scaled = d === "refeed" && slot === "carb1" ? grams * 1.5 : d === "low" && slot === "carb1" ? grams * 0.6 : grams;
          plan.meals[d][i][slot] = { food: f.name, amount: amountFor(f, Math.round(scaled / 5) * 5) };
        }
        if (tsp) plan.meals[d][i].salt = tsp.label;
      }
      const t = dayTotals(plan, d, bank);
      Object.assign(plan.targets[d], {
        protein: Math.round(t.protein), carbs: Math.round(t.carbs), fat: Math.round(t.fat), fiber: Math.round(t.fiber),
        sodiumMg: Math.round(t.sodiumMg / 100) * 100, potassiumMg: Math.round(t.potassiumMg / 100) * 100,
      });
    }
    plan.targets.high.intraOn = true;
    plan.targets.high.intraCarbs = 30;
    plan.cardio = { weeklyMinutes: 120, sessionsPerWeek: 4, minutesPerSession: 30, stepGoal: 8000, notes: "Fictional test client." };

    // One transaction (savePlan's own becomes a savepoint), so a failure leaves no client without a schedule or plan.
    const { c, version } = await db.transaction(async (tx) => {
      const [c] = await tx
        .insert(clients)
        .values({ displayName: FAKE_CLIENT_NAME, timezone: "America/New_York", status: "active", startDate: "2026-11-02" })
        .returning({ id: clients.id });
      await tx.insert(checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-11-02", days: [1], mainWeekday: 1 });
      const { version } = await savePlan(tx, { clientId: c.id, plan, reason: "Fictional test plan" });
      return { c, version };
    });
    console.log(`added ${FAKE_CLIENT_NAME} (${c.id}) with plan version ${version}`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(printableError(e));
  process.exit(1);
});
