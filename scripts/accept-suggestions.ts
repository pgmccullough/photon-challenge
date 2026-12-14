// Test helper: accepts every agent suggestion on a case, as a clinician clicking Confirm would.
// Usage: bun scripts/accept-suggestions.ts intake-robert
import { getCase } from "~/lib/db.server";
import { chooseOption } from "~/lib/pipeline.server";
const id = process.argv[2]!;
for (;;) {
  const row = await getCase(id);
  const next = row!.data.record.find((i) => i.status === "needs_choice" && i.recommendation);
  if (!next || row!.status === "error") break;
  await chooseOption(id, next.key, next.recommendation!.value);
}
const row = await getCase(id);
console.log(`status=${row!.status}`, row!.data.error ?? "");
console.log("lists:", row!.data.listStatus);
for (const x of row!.data.drafts) console.log(x.name, x.rxId, JSON.stringify(x.alerts, null, 1));
console.log("order:", row!.data.orderId, JSON.stringify(row!.data.orderAlerts));
