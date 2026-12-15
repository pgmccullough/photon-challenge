// Photon Network (GraphQL) with a cached machine token. Machine tokens can sync patients and draft
// prescriptions and orders, but can never sign: signing happens in Prescribe, in the browser.
import type { Option } from "./types";
import { traceCall } from "./trace.server";

const ENV = {
  auth: "https://auth.neutron.health/oauth/token",
  graphql: "https://network.neutron.health/graphql",
  audience: "https://api.neutron.health",
};
const METADATA = { source: "LLM_AGENT", client: "photon-challenge", sourceVersion: "0.1.0" };

let cached: { token: string; expiresAt: number } | null = null;

async function token() {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const res = await fetch(ENV.auth, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.PHOTON_BACKEND_CLIENT_ID,
      client_secret: process.env.PHOTON_BACKEND_CLIENT_SECRET,
      audience: ENV.audience,
      grant_type: "client_credentials",
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.access_token) throw new Error(`Photon token request failed (${res.status})`);
  cached = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return cached.token;
}

async function gql<T = any>(query: string, variables: Record<string, unknown>): Promise<T> {
  const body = { query, variables: { ...variables, metadata: METADATA } };
  const label = `POST ${ENV.graphql} · ${query.trim().match(/^(query|mutation)\s*\w*\s*(?:\([^)]*\))?\s*\{\s*(\w+)/)?.slice(1).join(" ") ?? "graphql"}`;
  const started = Date.now();
  const res = await fetch(ENV.graphql, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  traceCall({ service: "photon", label, ms: Date.now() - started, sent: body, received: json });
  if (json.errors?.length) throw new Error(`Photon: ${json.errors.map((e: any) => e.message).join("; ")}`);
  return json.data;
}

// ---- shared shapes ----

export type Change = {
  key: string;
  status: "APPLIED" | "REJECTED" | "AMBIGUOUS";
  severity: string | null;
  category: string | null;
  reason: string | null;
  options: Option[];
};

const CHANGES = `changes { key status severity category reason options { displayName value matchReasons { type } entity { ... on Treatment { form strength } } } }`;

function normalizeChanges(raw: any[] | undefined): Change[] {
  return (raw ?? []).map((c) => ({
    key: c.key,
    status: c.status,
    severity: c.severity,
    category: c.category,
    reason: c.reason,
    options: (c.options ?? []).map((o: any) => ({
      displayName: o.displayName,
      value: o.value,
      matchType: o.matchReasons?.[0]?.type,
      detail: o.entity?.strength ? [o.entity.strength, o.entity.form].filter(Boolean).join(" · ") : undefined,
    })),
  }));
}

/** Photon's own rule: pick automatically only when there is exactly one option and it matched exactly. */
export function autoPick(change: Change): Option | null {
  if (change.options.length !== 1) return null;
  const t = change.options[0].matchType;
  return t === "EXACT_NAME_MATCH" || t === "RXNORM_CODE_MATCH" ? change.options[0] : null;
}

// ---- patient ----

const PATIENT = `mutation Patient($patient: PatientInput!, $metadata: RequestMetadata!) {
  patient(patient: $patient, metadata: $metadata) {
    __typename
    ... on PatientPayload {
      patient { ... on Patient { id clinical {
        allergies { status entries { id name } }
        medications { status entries { id name } }
        diagnoses { status entries { id name } }
      } } }
      ${CHANGES}
    }
    ... on AmbiguousPatientMatch { reason candidates { id firstName lastName dateOfBirth } }
    ... on OperationError { type code message }
  }
}`;

export type PatientResult =
  | {
      kind: "ok";
      id: string | null;
      lists: { allergies: string; medications: string; diagnoses: string } | null;
      entries: { id: string; name: string }[]; // everything on file: allergies, medications, diagnoses
      changes: Change[];
    }
  | { kind: "ambiguous"; reason: string; candidates: Option[] }
  | { kind: "error"; message: string };

export async function patientMutation(patient: Record<string, unknown>): Promise<PatientResult> {
  const data = await gql(PATIENT, { patient });
  const r = data.patient;
  if (r.__typename === "AmbiguousPatientMatch") {
    return {
      kind: "ambiguous",
      reason: r.reason,
      candidates: r.candidates.map((c: any) => ({
        displayName: `${c.firstName} ${c.lastName} (${c.dateOfBirth})`,
        value: c.id,
      })),
    };
  }
  if (r.__typename === "OperationError") return { kind: "error", message: `${r.code}: ${r.message}` };
  const c = r.patient?.clinical;
  return {
    kind: "ok",
    id: r.patient?.id ?? null,
    lists: c
      ? {
          allergies: c.allergies?.status ?? "NOT_DOCUMENTED",
          medications: c.medications?.status ?? "NOT_DOCUMENTED",
          diagnoses: c.diagnoses?.status ?? "NOT_DOCUMENTED",
        }
      : null,
    entries: c
      ? [...(c.allergies?.entries ?? []), ...(c.medications?.entries ?? []), ...(c.diagnoses?.entries ?? [])]
      : [],
    changes: normalizeChanges(r.changes),
  };
}

// ---- prescription ----

const PRESCRIPTION = `mutation Prescription($prescription: PrescriptionInput!, $metadata: RequestMetadata!) {
  prescription(prescription: $prescription, metadata: $metadata) {
    __typename
    ... on PrescriptionPayload {
      prescription {
        id
        treatment { id name prescribableName }
        instructions
        dispense { quantity unit daysSupply refillsAllowed }
        screeningAlerts { severity type description }
        signing { state }
      }
      ${CHANGES}
    }
    ... on AmbiguousPrescriptionMatch { reason candidates { id instructions } }
    ... on OperationError { type code message }
  }
}`;

export type RxRecord = {
  id: string;
  name: string;
  instructions: string;
  dispense: string;
  alerts: { severity: string; type: string; description: string }[];
  signingState: string;
};

export type RxResult =
  | { kind: "ok"; rx: RxRecord | null; changes: Change[] }
  | { kind: "ambiguous"; reason: string; candidates: Option[] }
  | { kind: "error"; message: string };

export async function prescriptionMutation(prescription: Record<string, unknown>): Promise<RxResult> {
  const data = await gql(PRESCRIPTION, { prescription });
  const r = data.prescription;
  if (r.__typename === "AmbiguousPrescriptionMatch") {
    return {
      kind: "ambiguous",
      reason: r.reason,
      candidates: r.candidates.map((c: any) => ({ displayName: c.instructions ?? c.id, value: c.id })),
    };
  }
  if (r.__typename === "OperationError") return { kind: "error", message: `${r.code}: ${r.message}` };
  const p = r.prescription;
  return {
    kind: "ok",
    changes: normalizeChanges(r.changes),
    rx: p
      ? {
          id: p.id,
          name: p.treatment?.prescribableName ?? p.treatment?.name ?? "Unknown drug",
          instructions: p.instructions ?? "",
          dispense: p.dispense
            ? `${p.dispense.quantity ?? "?"} ${p.dispense.unit ?? ""}, ${p.dispense.daysSupply ?? "?"} days, ${p.dispense.refillsAllowed ?? 0} refills`
            : "",
          alerts: p.screeningAlerts ?? [],
          signingState: p.signing?.state ?? "UNSIGNED",
        }
      : null,
  };
}

// ---- order ----

const ORDER = `mutation Order($order: OrderInput!, $metadata: RequestMetadata!) {
  order(order: $order, metadata: $metadata) {
    __typename
    ... on OrderPayload {
      order { id state prescriptions { id signing { state } } screeningAlerts { severity type description } }
      ${CHANGES}
    }
    ... on AmbiguousOrderMatch { reason candidates { id prescriptions { id treatment { name } } } }
    ... on OperationError { type code message }
  }
}`;

export type OrderResult =
  | {
      kind: "ok";
      id: string | null;
      state: string | null;
      alerts: { severity: string; type: string; description: string }[];
      rxStates: { id: string; state: string }[];
      changes: Change[];
    }
  | { kind: "ambiguous"; reason: string; candidates: Option[] }
  | { kind: "error"; message: string };

export async function orderMutation(order: Record<string, unknown>): Promise<OrderResult> {
  const data = await gql(ORDER, { order });
  const r = data.order;
  if (r.__typename === "AmbiguousOrderMatch") {
    return {
      kind: "ambiguous",
      reason: r.reason,
      candidates: r.candidates.map((c: any) => ({
        displayName: c.prescriptions.map((p: any) => p.treatment?.name).join(", ") || c.id,
        value: c.id,
      })),
    };
  }
  if (r.__typename === "OperationError") return { kind: "error", message: `${r.code}: ${r.message}` };
  return {
    kind: "ok",
    id: r.order?.id ?? null,
    state: r.order?.state ?? null,
    alerts: r.order?.screeningAlerts ?? [],
    rxStates: (r.order?.prescriptions ?? []).map((p: any) => ({ id: p.id, state: p.signing?.state })),
    changes: normalizeChanges(r.changes),
  };
}
