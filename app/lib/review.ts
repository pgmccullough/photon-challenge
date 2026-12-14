import type { CaseData } from "./types";

/** Everything the clinician must explicitly acknowledge before Prescribe appears. */
export function requiredAcks(d: CaseData) {
  const acks: { key: string; label: string }[] = [];
  d.extraction?.flags.forEach((f, i) => {
    if (f.severity !== "info") acks.push({ key: `flag:${i}`, label: f.text });
  });
  d.drafts.forEach((x) => x.alerts.forEach((a, i) => acks.push({ key: `alert:${x.key}:${i}`, label: a.description })));
  d.drafts.forEach((x) =>
    (x.advisories ?? []).forEach((a, i) => acks.push({ key: `advisory:${x.key}:${i}`, label: `${x.name}: ${a}` })),
  );
  d.orderAlerts.forEach((a, i) => acks.push({ key: `order:${i}`, label: a.description }));
  for (const g of recordGaps(d)) acks.push({ key: `gap:${g.list}`, label: g.text });
  return acks;
}

export const outstandingAcks = (d: CaseData) => requiredAcks(d).filter((a) => !d.acknowledged.includes(a.key));

/**
 * Where screening is blind: Photon has nothing on file, or the patient mentioned something that isn't
 * recorded. Photon's docs: "A patient with an empty record gets no alerts, but that doesn't mean the drug
 * is safe." This makes that visible instead of letting an empty alert list look like a clean bill.
 */
export function recordGaps(d: CaseData) {
  const gaps: { list: string; text: string }[] = [];
  if (!d.listStatus || !d.extraction) return gaps;
  const lists = [
    ["allergies", "allergy", d.listStatus.allergies],
    ["medications", "medication", d.listStatus.medications],
  ] as const;
  for (const [list, kind, status] of lists) {
    const missing = d.record.filter((r) => r.kind === kind && r.status !== "applied").length;
    if (status === "NOT_DOCUMENTED")
      gaps.push({
        list,
        text: `Photon has no ${list} on file for this patient, so screening cannot check against them. No alert does not mean no conflict.`,
      });
    else if (missing)
      gaps.push({ list, text: `${missing} ${kind}(s) the patient mentioned are not on file in Photon and won't be screened.` });
  }
  return gaps;
}
