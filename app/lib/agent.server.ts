// The intake agent. Two narrow Claude calls, each with structured output:
//  1. extractIntake: turn a free-text intake into facts, each tied to a verbatim quote, plus proposed
//     prescriptions and flags for the clinician.
//  2. recommendOptions: when Photon returns several catalog matches, rank them and explain the pick.
// Neither call writes to Photon or decides anything on its own: the pipeline sends Photon only what
// the intake says, and every recommendation waits for a clinician's click.
import { traceCall } from "./trace.server";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Extraction, Option } from "./types";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
const client = new Anthropic();

const ExtractionSchema = z.object({
  patient: z.object({
    firstName: z.string(),
    lastName: z.string(),
    dateOfBirth: z.string().describe("YYYY-MM-DD"),
    sex: z.enum(["MALE", "FEMALE", "UNKNOWN"]),
    phone: z.string().describe("E.164, e.g. +12125550141"),
    email: z.string().nullable(),
  }),
  chiefComplaint: z.string(),
  allergies: z.array(z.object({ name: z.string(), reaction: z.string().nullable(), quote: z.string() })),
  allergiesStatus: z.enum(["listed", "none_reported", "unclear"]),
  medications: z.array(z.object({ name: z.string(), quote: z.string() })),
  medicationsStatus: z.enum(["listed", "none_reported", "unclear"]),
  conditions: z.array(z.object({ name: z.string(), icd10Hint: z.string().nullable(), quote: z.string() })),
  conditionsStatus: z.enum(["listed", "none_reported", "unclear"]),
  proposed: z.array(
    z.object({
      drug: z.string(),
      strength: z.string(),
      form: z.string(),
      instructions: z.string(),
      quantity: z.number(),
      unit: z.string(),
      daysSupply: z.number(),
      refills: z.number(),
      indication: z.string(),
      rationale: z.string(),
      quote: z.string(),
    }),
  ),
  flags: z.array(z.object({ severity: z.enum(["info", "caution", "stop"]), text: z.string(), quote: z.string() })),
  questionsForClinician: z.array(z.string()),
});

const EXTRACT_SYSTEM = `You prepare asynchronous telehealth intakes for a licensed clinician at a US virtual clinic. The clinician reviews everything you produce, decides, and signs; you never prescribe.

Read the patient's intake and return structured facts.

Facts about the patient
- Record only what the intake says. Never infer an allergy, medication or condition the patient did not state.
- Every allergy, medication, condition, proposal and flag carries "quote": the shortest verbatim span of the intake that supports it, copied exactly, character for character, so the clinician can find it.
- Allergy and medication names: the plain ingredient or class the patient named, e.g. "sulfamethoxazole" for Bactrim, "penicillin", "sertraline 50 mg oral tablet". Leave PRN over-the-counter use out of medications unless the patient takes it regularly.
- allergiesStatus is "none_reported" only when the patient clearly says they have none (e.g. "NKDA", "none"). If the answer is vague or blank, it is "unclear" and allergies holds whatever can be named, or nothing. The same rule applies to medicationsStatus and conditionsStatus.
- icd10Hint: the most specific ICD-10-CM code you are confident in, or null.
- Normalize dates to YYYY-MM-DD and phone numbers to E.164 (+1 for US numbers).

Proposed prescriptions
- Propose what a careful clinician would most likely consider first-line for this visit under common US outpatient guidance, or the refill the patient asked for. Use generic names in "drug" (just the ingredient, e.g. "nitrofurantoin"), with strength and form separately.
- If the intake reveals a reason the obvious choice may be wrong (an allergy, an interaction, pregnancy, a red-flag symptom), still propose the best option for the clinician to evaluate, and raise the problem in flags. Do not quietly substitute or drop it.
- rationale: one or two sentences a clinician can check quickly.

Flags
- "stop": something the clinician must resolve before signing (a likely serious interaction, a symptom that needs in-person care, an allergy that conflicts with the proposal).
- "caution": something worth confirming (unknown pregnancy status, vague allergy history, a missing piece of history).
- "info": useful context.
Keep flags specific and short. questionsForClinician: what the clinician may want to ask the patient before signing.`;

/** Records a Claude call for the timeline: the request as sent, and the response's structured output. */
function traceClaude(
  label: string,
  request: { model: string; max_tokens: number; output_config: { effort: string; format: { schema?: unknown } }; system: string; messages: unknown[] },
  response: { id: string; stop_reason: string | null; usage: unknown; parsed_output?: unknown },
  started: number,
) {
  traceCall({
    service: "claude",
    label: `POST /v1/messages · ${label}`,
    ms: Date.now() - started,
    sent: {
      ...request,
      output_config: { effort: request.output_config.effort, format: { type: "json_schema", schema: request.output_config.format.schema } },
    },
    received: { id: response.id, stop_reason: response.stop_reason, usage: response.usage, parsed_output: response.parsed_output },
  });
}

export async function extractIntake(intakeText: string): Promise<Extraction> {
  const request = {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "high" as const, format: zodOutputFormat(ExtractionSchema) },
    system: EXTRACT_SYSTEM,
    messages: [{ role: "user" as const, content: `<intake>\n${intakeText}\n</intake>` }],
  };
  const started = Date.now();
  const response = await client.messages.parse(request);
  traceClaude("extract facts", request, response, started);
  if (response.stop_reason === "refusal") throw new Error("The model declined to process this intake.");
  const out = response.parsed_output;
  if (!out) throw new Error("The model's extraction did not match the expected structure.");
  return {
    ...out,
    proposed: out.proposed.map((p, i) => ({ ...p, key: `rx${i}` })),
  };
}

const RecommendationSchema = z.object({
  recommendations: z.array(
    z.object({
      key: z.string(),
      value: z.string().nullable().describe("The chosen option's value, copied exactly, or null if none fits"),
      why: z.string(),
    }),
  ),
});

export type ChoiceRequest = {
  key: string;
  kind: string;
  sent: string; // what was sent to Photon
  quote: string;
  hint?: string; // e.g. the strength and form the intake asked for
  options: Option[];
};

const RANK_SYSTEM = `Photon, a prescribing platform, could not match some entries to its catalog exactly and returned candidate options. For each item, recommend the option that best matches what the patient said, or null if none fits.

- Choose only from the options given, and copy the chosen "value" exactly.
- Prefer the entry that matches the patient's words at the right level: a drug-class allergy ("penicillin") maps to the class or ingredient entry, not a specific product; a medication maps to the exact ingredient, strength and form; a diagnosis maps to the general code for what was described, never to a more specific or unrelated condition (no pregnancy, neonatal or infectious-organism codes unless stated).
- "why" is one short sentence for the clinician who confirms it.
A clinician sees every recommendation and confirms or overrides it.`;

export async function recommendOptions(requests: ChoiceRequest[]) {
  if (requests.length === 0) return new Map<string, { value: string; why: string } | null>();
  const request = {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "medium" as const, format: zodOutputFormat(RecommendationSchema) },
    system: RANK_SYSTEM,
    messages: [{ role: "user" as const, content: JSON.stringify(requests, null, 1) }],
  };
  const started = Date.now();
  const response = await client.messages.parse(request);
  traceClaude("rank options", request, response, started);
  const result = new Map<string, { value: string; why: string } | null>();
  for (const r of response.parsed_output?.recommendations ?? []) {
    const req = requests.find((q) => q.key === r.key);
    // Never trust an id the model produced: it must be one Photon offered.
    const valid = req && r.value && req.options.some((o) => o.value === r.value);
    result.set(r.key, valid ? { value: r.value!, why: r.why } : null);
  }
  return result;
}
