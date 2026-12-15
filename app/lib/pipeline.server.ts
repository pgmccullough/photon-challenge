// Moves one case from intake to "ready to sign":
//   extract (Claude) -> sync patient (Photon) -> record allergies/meds/diagnoses one by one ->
//   look up each proposed drug -> ask Claude to rank anything ambiguous -> wait for the clinician ->
//   draft prescriptions and the order -> clinician acknowledges alerts and signs in Prescribe.
// The patient record is completed before anything is drafted, so screening sees it.
import { intakeById } from "~/data/intakes";
import { extractIntake, recommendOptions, type ChoiceRequest } from "./agent.server";
import { getCase, saveCase } from "./db.server";
import { autoPick, orderMutation, patientMutation, prescriptionMutation, type Change } from "./photon.server";
import { takeCalls, withTrace } from "./trace.server";
import { emptyCaseData, type CaseData, type CaseStatus, type ItemKind, type RecordItem } from "./types";

const now = () => new Date().toISOString();
const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
// Each entry carries the Claude/Photon calls made since the previous one: the calls it reports on.
const log = (d: CaseData, actor: "agent" | "app" | "photon" | "clinician", text: string) => {
  const calls = takeCalls();
  d.log.push({ at: now(), actor, text, ...(calls ? { calls } : {}) });
};

// The case being processed right now, kept in memory so the page can show each step as it happens.
// (The database gets the case at the end of each phase; this is only for watching it work.)
const live = new Map<string, CaseData>();
export const liveCase = (intakeId: string) => live.get(intakeId);

const LIST_FIELD: Record<Exclude<ItemKind, "treatment">, "allergies" | "medications" | "diagnoses"> = {
  allergy: "allergies",
  medication: "medications",
  diagnosis: "diagnoses",
};

function entryFor(kind: ItemKind, ref: Record<string, string>) {
  return kind === "medication" ? { ...ref, status: "ACTIVE" } : ref;
}

/** Applies Photon's answer about one entry to the item, auto-confirming only an exact single match. */
async function applyChange(d: CaseData, item: RecordItem, change: Change | undefined) {
  if (!change) {
    item.status = "rejected";
    item.photonReason = "Photon returned no change for this entry.";
    return;
  }
  item.photonReason = change.reason ?? undefined;
  if (change.status === "APPLIED") {
    item.status = "applied";
    item.resolved = { displayName: item.label, value: "", by: "photon" };
    return;
  }
  if (change.status === "AMBIGUOUS") {
    const exact = autoPick(change);
    if (exact && item.kind !== "treatment") {
      await recordEntry(d, item, exact.value, exact.displayName, "photon");
      return;
    }
    item.status = "needs_choice";
    item.options = change.options;
    return;
  }
  item.status = "rejected";
}

async function recordEntry(
  d: CaseData,
  item: RecordItem,
  id: string,
  displayName: string,
  by: "photon" | "clinician",
) {
  const field = LIST_FIELD[item.kind as Exclude<ItemKind, "treatment">];
  // A returning patient may already have this entry; Photon rejects a duplicate add.
  const current = await patientMutation({ id: d.patientId });
  if (current.kind === "ok" && current.entries.some((e) => e.id === id)) {
    if (current.lists) d.listStatus = current.lists;
    item.status = "applied";
    item.resolved = { displayName, value: id, by };
    log(d, "photon", `${displayName} was already on file for this patient`);
    return;
  }
  const res = await patientMutation({
    id: d.patientId,
    clinical: { [field]: { add: [entryFor(item.kind, { id })] } },
  });
  if (res.kind !== "ok") throw new Error(`Photon refused ${item.kind} "${displayName}"`);
  const change = res.changes[0];
  if (change?.status !== "APPLIED") throw new Error(change?.reason ?? `Photon did not record ${displayName}`);
  if (res.lists) d.listStatus = res.lists;
  item.status = "applied";
  item.resolved = { displayName, value: id, by };
  log(d, by === "clinician" ? "clinician" : "photon", `Recorded ${item.kind}: ${displayName}`);
}

async function recordByName(d: CaseData, item: RecordItem) {
  const field = LIST_FIELD[item.kind as Exclude<ItemKind, "treatment">];
  log(d, "app", `Sending ${item.kind} "${item.label}" to Photon…`);
  const res = await patientMutation({
    id: d.patientId,
    clinical: { [field]: { add: [entryFor(item.kind, { name: item.label })] } },
  });
  if (res.kind !== "ok") {
    item.status = "rejected";
    item.photonReason = res.kind === "error" ? res.message : res.reason;
    return;
  }
  if (res.lists) d.listStatus = res.lists;
  await applyChange(d, item, res.changes.find((c) => c.key.startsWith(`clinical.${field}`)));
  if (item.status === "applied" && item.resolved?.by === "photon" && !item.resolved.value)
    log(d, "photon", `Recorded ${item.kind}: ${item.label}`);
  if (item.status === "needs_choice")
    log(d, "photon", `"${item.label}" matches ${n(item.options?.length ?? 0, "catalog entry", "catalog entries")}. Not saved; a human must choose`);

  // Photon's own advice for a diagnosis name it can't find: send an ICD-10 code. The agent suggested one;
  // the code is shown on the row so the clinician can check it.
  const code = d.extraction?.conditions.find((c) => c.name === item.label)?.icd10Hint;
  if (item.kind === "diagnosis" && item.status === "rejected" && code) {
    const retry = await patientMutation({ id: d.patientId, clinical: { diagnoses: { add: [{ icd10Code: code }] } } });
    const change = retry.kind === "ok" ? retry.changes.find((c) => c.key.startsWith("clinical.diagnoses")) : undefined;
    if (retry.kind === "ok" && change?.status === "APPLIED") {
      if (retry.lists) d.listStatus = retry.lists;
      item.status = "applied";
      item.resolved = { displayName: `ICD-10 ${code}`, value: code, by: "agent-code" };
      log(d, "agent", `Photon had no diagnosis named "${item.label}"; recorded the agent's ICD-10 code ${code}`);
    }
  }
  if (item.status === "rejected") log(d, "photon", `Not recorded: "${item.label}". ${item.photonReason ?? ""}`.trim());
}

async function markNone(d: CaseData, field: "allergies" | "medications" | "diagnoses") {
  const res = await patientMutation({ id: d.patientId, clinical: { [field]: { none: true } } });
  if (res.kind === "ok" && res.lists) d.listStatus = res.lists;
  log(d, "photon", `Recorded no known ${field}, as the patient reported`);
}

async function lookupTreatment(d: CaseData, item: RecordItem) {
  const rx = d.extraction!.proposed.find((p) => p.key === item.key.replace("treatment:", ""))!;
  log(d, "app", `Looking up ${rx.drug} in Photon's drug catalog…`);
  const res = await prescriptionMutation({ patient: { id: d.patientId }, treatment: { name: rx.drug } });
  if (res.kind === "ok" && res.rx) {
    // An exact match drafted immediately. Keep the id; the sig and dispense are filled in at draft time.
    item.status = "needs_choice";
    item.options = [{ displayName: res.rx.name, value: `existing:${res.rx.id}` }];
    log(d, "photon", `Exact catalog match for ${rx.drug}: ${res.rx.name}`);
    return;
  }
  if (res.kind === "ok") {
    await applyChange(d, item, res.changes.find((c) => c.key === "treatment"));
    log(d, "photon", item.status === "needs_choice" ? `${n(item.options?.length ?? 0, "catalog product matches", "catalog products match")} ${rx.drug}` : `No catalog match for ${rx.drug}`);
    return;
  }
  item.status = "rejected";
  item.photonReason = res.kind === "error" ? res.message : res.reason;
}

/** Runs the agent on a fresh case. Safe to call in the background. */
export function processCase(intakeId: string) {
  return withTrace(() => runCase(intakeId));
}

async function runCase(intakeId: string) {
  const intake = intakeById(intakeId);
  if (!intake) throw new Error(`Unknown intake ${intakeId}`);
  if (live.has(intakeId)) return; // already running
  const d = emptyCaseData();
  live.set(intakeId, d);
  try {
    log(d, "app", "Started: sending the intake text to Claude");
    await saveCase(intakeId, "processing", d);
    log(d, "agent", "Claude is reading the intake…");
    const ex = await extractIntake(intake.text);
    d.extraction = ex;
    log(
      d,
      "agent",
      `Extracted ${n(ex.allergies.length, "allergy", "allergies")}, ${n(ex.medications.length, "medication", "medications")}, ${n(ex.conditions.length, "condition", "conditions")}, ${n(ex.proposed.length, "proposed prescription", "proposed prescriptions")}, ${n(ex.flags.length, "flag", "flags")}`,
    );
    await saveCase(intakeId, "processing", d);

    log(d, "app", `Asking Photon to find or create ${ex.patient.firstName} ${ex.patient.lastName}…`);
    const p = await patientMutation({
      demographic: {
        name: { first: ex.patient.firstName, last: ex.patient.lastName },
        dateOfBirth: ex.patient.dateOfBirth,
        sex: ex.patient.sex,
      },
      contact: { phone: ex.patient.phone, ...(ex.patient.email ? { email: ex.patient.email } : {}) },
    });
    if (p.kind === "ambiguous") {
      d.patientCandidates = p.candidates;
      log(d, "photon", `Several existing patients could match: ${p.reason}`);
      await saveCase(intakeId, "needs_review", d);
      return;
    }
    if (p.kind === "error" || !p.id) {
      const why = p.kind === "error" ? p.message : p.changes.filter((c) => c.status !== "APPLIED").map((c) => c.reason).join("; ");
      throw new Error(`Photon could not sync the patient: ${why}`);
    }
    d.patientId = p.id;
    if (p.lists) d.listStatus = p.lists;
    log(d, "photon", `Patient matched or created: ${p.id}`);
    await continueWithPatient(intakeId, d);
  } catch (e) {
    d.error = e instanceof Error ? e.message : String(e);
    log(d, "app", `Stopped: ${d.error}`);
    await saveCase(intakeId, "error", d);
  } finally {
    live.delete(intakeId);
  }
}

async function continueWithPatient(intakeId: string, d: CaseData) {
  const ex = d.extraction!;
  const items: RecordItem[] = [
    ...ex.allergies.map((a, i): RecordItem => ({ key: `allergy:${i}`, kind: "allergy", label: a.name, quote: a.quote, status: "skipped" })),
    ...ex.medications.map((m, i): RecordItem => ({ key: `medication:${i}`, kind: "medication", label: m.name, quote: m.quote, status: "skipped" })),
    ...ex.conditions.map((c, i): RecordItem => ({ key: `diagnosis:${i}`, kind: "diagnosis", label: c.name, quote: c.quote, status: "skipped" })),
  ];
  d.record = items;

  // Record what the patient said, one entry per call, so one ambiguous entry doesn't block the rest.
  for (const item of items) await recordByName(d, item);
  if (ex.allergiesStatus === "none_reported" && ex.allergies.length === 0) await markNone(d, "allergies");
  if (ex.medicationsStatus === "none_reported" && ex.medications.length === 0) await markNone(d, "medications");
  await saveCase(intakeId, "processing", d);

  for (const rx of ex.proposed) {
    const item: RecordItem = {
      key: `treatment:${rx.key}`,
      kind: "treatment",
      label: `${rx.drug} ${rx.strength} ${rx.form}`,
      quote: rx.quote,
      status: "skipped",
    };
    d.record.push(item);
    await lookupTreatment(d, item);
  }

  // Ask Claude to rank whatever Photon could not match exactly.
  const pending = d.record.filter((i) => i.status === "needs_choice" && i.options?.length);
  const requests: ChoiceRequest[] = pending.map((i) => {
    const rx = ex.proposed.find((p) => `treatment:${p.key}` === i.key);
    return {
      key: i.key,
      kind: i.kind,
      sent: i.label,
      quote: i.quote,
      hint: rx ? `${rx.strength} ${rx.form}; ${rx.instructions}` : undefined,
      options: i.options!.slice(0, 20),
    };
  });
  if (requests.length) {
    log(d, "agent", `Claude is ranking Photon's options for ${requests.length} unresolved entries…`);
    const recs = await recommendOptions(requests);
    log(d, "agent", `Suggested a match for ${[...recs.values()].filter(Boolean).length} of ${requests.length}, each with a reason. Nothing saved until you confirm`);
    for (const i of pending) {
      i.recommendation = recs.get(i.key) ?? null;
      // Show the suggestion first; the rest keep Photon's order.
      const v = i.recommendation?.value;
      if (v && i.options) i.options = [...i.options.filter((o) => o.value === v), ...i.options.filter((o) => o.value !== v)];
    }
  }
  await advance(intakeId, d);
}

/** Drafts prescriptions and the order once nothing is waiting on the clinician. */
async function advance(intakeId: string, d: CaseData) {
  if (d.record.some((i) => i.status === "needs_choice") || !d.patientId) {
    const waiting = d.record.filter((i) => i.status === "needs_choice").length;
    if (waiting) log(d, "app", `Waiting on you: ${n(waiting, "catalog match", "catalog matches")} to confirm before anything is drafted`);
    await saveCase(intakeId, "needs_review", d);
    return;
  }
  const ex = d.extraction!;
  for (const rx of ex.proposed) {
    const item = d.record.find((i) => i.key === `treatment:${rx.key}`);
    if (!item?.resolved?.value || d.drafts.some((x) => x.key === rx.key)) continue;
    const existing = item.resolved.value.startsWith("existing:") ? item.resolved.value.slice(9) : null;
    const fields = {
      instructions: rx.instructions,
      dispense: { quantity: rx.quantity, unit: rx.unit, daysSupply: rx.daysSupply, refillsAllowed: rx.refills },
    };
    log(d, "app", `Asking Photon to draft ${item.resolved.displayName} and screen it against the record…`);
    let res = await prescriptionMutation(
      existing
        ? { id: existing, ...fields }
        : { patient: { id: d.patientId }, treatment: { id: item.resolved.value }, ...fields },
    );
    if (res.kind === "ambiguous" && res.candidates[0]) {
      // The patient already has drafts in progress (an earlier run of this demo). Continue the first one,
      // and say so: this changes nothing clinical, because we resend the drug, sig and dispense.
      log(d, "photon", `Photon found drafts in progress for this patient; continuing ${res.candidates[0].value}`);
      res = await prescriptionMutation({ id: res.candidates[0].value, treatment: { id: item.resolved.value }, ...fields });
    }
    if (res.kind !== "ok" || !res.rx) {
      const why =
        res.kind === "ok" ? res.changes.filter((c) => c.status !== "APPLIED").map((c) => c.reason).join("; ") : res.kind === "error" ? res.message : res.reason;
      throw new Error(`Photon could not draft ${item.label}: ${why}`);
    }
    const advisoryChanges = res.changes.filter((c) => c.severity !== "INFO" && c.status === "APPLIED" && c.reason);
    const advisories = advisoryChanges.map((c) => c.reason!);
    const evidence = {
      screeningAlerts: res.rx.alerts,
      changes: advisoryChanges.map(({ key, status, severity, category, reason }) => ({ key, status, severity, category, reason })),
    };
    d.drafts.push({ key: rx.key, rxId: res.rx.id, name: res.rx.name, instructions: res.rx.instructions, dispense: res.rx.dispense, alerts: res.rx.alerts, advisories, evidence, signingState: res.rx.signingState });
    log(d, "photon", `Drafted ${res.rx.name} (${res.rx.id}), ${res.rx.alerts.length} screening alerts`);
    for (const a of advisories) log(d, "photon", `Advisory on ${res.rx.id}: ${a}`);
  }

  if (d.drafts.length) {
    log(d, "app", "Asking Photon to put the drafts in an order…");
    let o = await orderMutation(
      d.orderId
        ? { id: d.orderId, prescriptions: { add: d.drafts.map((x) => ({ id: x.rxId })) } }
        : { patient: { id: d.patientId }, prescriptions: { add: d.drafts.map((x) => ({ id: x.rxId })) } },
    );
    if (o.kind === "ambiguous" && o.candidates[0]) {
      log(d, "photon", `Photon found draft orders in progress; adding to ${o.candidates[0].value}`);
      o = await orderMutation({ id: o.candidates[0].value, prescriptions: { add: d.drafts.map((x) => ({ id: x.rxId })) } });
    }
    if (o.kind !== "ok" || !o.id) throw new Error("Photon could not draft the order");
    d.orderId = o.id;
    d.orderAlerts = o.alerts;
    log(d, "photon", `Draft order ${o.id} ready for signature`);
    log(d, "app", "Ready for your review. Prescribe unlocks once every warning is acknowledged");
  }
  await saveCase(intakeId, d.drafts.length ? "ready_to_sign" : "needs_review", d);
}

// ---- clinician actions ----

// One action per case at a time: each reads the case, calls Photon, then writes the whole case back,
// so two quick clicks must not interleave. (In-process lock; enough for a single-server demo.)
const locks = new Map<string, Promise<unknown>>();

async function withCase(intakeId: string, fn: (d: CaseData, status: CaseStatus) => Promise<void>) {
  const prev = locks.get(intakeId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(() => withTrace(async () => {
    const row = await getCase(intakeId);
    if (!row) throw new Error("Case not found");
    const d = row.data;
    d.error = undefined; // a retry starts clean; a new failure sets it again
    try {
      await fn(d, row.status === "error" ? "needs_review" : row.status);
    } catch (e) {
      d.error = e instanceof Error ? e.message : String(e);
      log(d, "app", `Stopped: ${d.error}`);
      await saveCase(intakeId, "error", d);
    }
  }));
  locks.set(intakeId, run);
  return run;
}

export async function choosePatient(intakeId: string, patientId: string) {
  await withCase(intakeId, async (d) => {
    d.patientId = patientId;
    d.patientCandidates = undefined;
    log(d, "clinician", `Confirmed existing patient ${patientId}`);
    await continueWithPatient(intakeId, d);
  });
}

export async function chooseOption(intakeId: string, key: string, value: string) {
  await withCase(intakeId, async (d) => {
    const item = d.record.find((i) => i.key === key);
    const option = item?.options?.find((o) => o.value === value);
    if (!item || !option) throw new Error("That option is no longer available");
    if (item.kind === "treatment") {
      item.status = "applied";
      item.resolved = { displayName: option.displayName, value, by: "clinician" };
      log(d, "clinician", `Chose ${option.displayName}`);
    } else {
      await recordEntry(d, item, value, option.displayName, "clinician");
    }
    await advance(intakeId, d);
  });
}

export async function skipItem(intakeId: string, key: string) {
  await withCase(intakeId, async (d) => {
    const item = d.record.find((i) => i.key === key);
    if (!item) return;
    item.status = "skipped";
    log(d, "clinician", `Left out ${item.kind} "${item.label}"`);
    await advance(intakeId, d);
  });
}

export async function acknowledge(intakeId: string, alertKey: string) {
  await withCase(intakeId, async (d, status) => {
    if (!d.acknowledged.includes(alertKey)) d.acknowledged.push(alertKey);
    log(d, "clinician", `Acknowledged ${alertKey}`);
    await saveCase(intakeId, status, d);
  });
}

/** Called after Prescribe reports the send. Checks with Photon instead of trusting the browser. */
export async function confirmSent(intakeId: string) {
  await withCase(intakeId, async (d, status) => {
    if (!d.orderId) return;
    const o = await orderMutation({ id: d.orderId });
    if (o.kind === "ok" && o.state === "SUBMITTED") {
      log(d, "photon", `Order ${d.orderId} sent; Photon texted the patient to choose a pharmacy`);
      await saveCase(intakeId, "sent", d);
    } else {
      await saveCase(intakeId, status, d);
    }
  });
}
