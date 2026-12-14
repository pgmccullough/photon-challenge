// SQLite through libsql + Drizzle. Photon is the system of record for patients, prescriptions and
// orders; this only keeps the agent's work: what it extracted, where each fact came from, and the
// clinician's decisions.
import { createClient } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { INTAKES } from "~/data/intakes";
import { emptyCaseData, type CaseData, type CaseStatus } from "./types";

export const cases = sqliteTable("cases", {
  intakeId: text("intake_id").primaryKey(),
  status: text("status").$type<CaseStatus>().notNull(),
  data: text("data", { mode: "json" }).$type<CaseData>().notNull(),
  updatedAt: text("updated_at").notNull(),
});

const client = createClient({ url: process.env.DATABASE_URL ?? "file:photon-challenge.db" });
export const db = drizzle(client);

let ready: Promise<void> | null = null;
function init() {
  ready ??= (async () => {
    await client.execute(
      "CREATE TABLE IF NOT EXISTS cases (intake_id TEXT PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL)",
    );
    for (const intake of INTAKES) {
      await db
        .insert(cases)
        .values({ intakeId: intake.id, status: "new", data: emptyCaseData(), updatedAt: new Date().toISOString() })
        .onConflictDoNothing();
    }
  })();
  return ready;
}

export async function listCases() {
  await init();
  return db.select().from(cases);
}

export async function getCase(intakeId: string) {
  await init();
  const [row] = await db.select().from(cases).where(eq(cases.intakeId, intakeId));
  return row ?? null;
}

export async function saveCase(intakeId: string, status: CaseStatus, data: CaseData) {
  await init();
  await db
    .update(cases)
    .set({ status, data, updatedAt: new Date().toISOString() })
    .where(eq(cases.intakeId, intakeId));
}

export async function resetCase(intakeId: string) {
  await saveCase(intakeId, "new", emptyCaseData());
}

export async function resetAll() {
  for (const i of INTAKES) await resetCase(i.id);
}
