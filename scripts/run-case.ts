// Runs the agent on one intake without the UI. Usage: bun scripts/run-case.ts intake-maya
import { processCase } from "~/lib/pipeline.server";
import { getCase } from "~/lib/db.server";
const id = process.argv[2] ?? "intake-maya";
const t = Date.now();
await processCase(id);
const row = await getCase(id);
console.log(`status=${row?.status} in ${((Date.now() - t) / 1000).toFixed(1)}s`);
const d = row!.data;
console.log("flags:", JSON.stringify(d.extraction?.flags, null, 1));
for (const i of d.record) console.log(`- [${i.status}] ${i.kind}: ${i.label}${i.resolved ? " -> " + i.resolved.displayName : ""}${i.recommendation ? ` | rec: ${i.options?.find(o => o.value === i.recommendation!.value)?.displayName} (${i.recommendation.why})` : ""}${i.status === "rejected" ? " | " + i.photonReason : ""}`);
console.log("lists:", d.listStatus, "drafts:", d.drafts.length, "order:", d.orderId, d.error ?? "");
