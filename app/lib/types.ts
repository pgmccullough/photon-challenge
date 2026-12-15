// Shared shapes for a "case": one intake moving from agent extraction to a signed, sent order.

export type Quote = string; // verbatim text from the intake that a fact came from

export type Option = {
  displayName: string;
  value: string; // the Photon id to resend (alg_, med_, dx_, ...)
  matchType?: string; // EXACT_NAME_MATCH, FUZZY_NAME_MATCH, ...
  detail?: string; // strength / form, when Photon gives them
};

export type ItemKind = "allergy" | "medication" | "diagnosis" | "treatment";

// One thing the agent asked Photon to record, and what Photon said back.
export type RecordItem = {
  key: string; // stable id inside the case
  kind: ItemKind;
  label: string; // what the agent sent, e.g. "sulfa drugs"
  quote: Quote;
  status: "applied" | "needs_choice" | "rejected" | "skipped";
  photonReason?: string; // Photon's own explanation, shown verbatim
  options?: Option[];
  recommendation?: { value: string; why: string } | null; // the agent's pick, never applied on its own
  resolved?: { displayName: string; value: string; by: "photon" | "clinician" | "agent-code" };
};

export type ProposedRx = {
  key: string;
  drug: string; // generic name for search, e.g. "nitrofurantoin"
  strength: string;
  form: string;
  instructions: string;
  quantity: number;
  unit: string;
  daysSupply: number;
  refills: number;
  indication: string;
  rationale: string;
  quote: Quote;
};

export type DraftRx = {
  key: string; // matches ProposedRx.key
  rxId: string;
  name: string;
  instructions: string;
  dispense: string;
  alerts: { severity: string; type: string; description: string }[];
  // Advisories Photon attached to the draft, e.g. "screening could not be completed". These sit in
  // `changes`, not in `screeningAlerts`, so an empty alert list can hide them.
  advisories: string[];
  // The parts of Photon's response that show this, verbatim, for the clinician (and a skeptical reviewer).
  evidence?: { screeningAlerts: unknown[]; changes: unknown[] };
  signingState: string;
};

export type Flag = { severity: "info" | "caution" | "stop"; text: string; quote: Quote };

export type Extraction = {
  patient: {
    firstName: string;
    lastName: string;
    dateOfBirth: string; // YYYY-MM-DD
    sex: "MALE" | "FEMALE" | "UNKNOWN";
    phone: string; // E.164
    email: string | null;
  };
  chiefComplaint: string;
  allergies: { name: string; reaction: string | null; quote: Quote }[];
  allergiesStatus: "listed" | "none_reported" | "unclear";
  medications: { name: string; quote: Quote }[];
  medicationsStatus: "listed" | "none_reported" | "unclear";
  conditions: { name: string; icd10Hint: string | null; quote: Quote }[];
  conditionsStatus: "listed" | "none_reported" | "unclear";
  proposed: ProposedRx[];
  flags: Flag[];
  questionsForClinician: string[];
};

// "agent" is Claude, "app" is this app's own code, "photon" is Photon's answer, "clinician" is the human.
// An entry ending in "…" is a call that has started; the next entry is its result.
// One call to Claude or Photon, exactly as sent and received (minus credentials).
export type ApiCall = { service: "claude" | "photon"; label: string; ms: number; sent: unknown; received: unknown };

// `calls` are the API calls made since the previous entry, i.e. the calls this entry reports on.
export type LogEntry = {
  at: string;
  actor: "agent" | "app" | "photon" | "clinician";
  text: string;
  calls?: ApiCall[];
};

export type CaseStatus =
  | "new"
  | "processing"
  | "needs_review" // record or drug choices are waiting on the clinician
  | "ready_to_sign" // drafts exist; clinician acknowledges alerts, then signs in Prescribe
  | "sent"
  | "error";

export type CaseData = {
  extraction?: Extraction;
  patientId?: string;
  patientCandidates?: Option[];
  record: RecordItem[];
  listStatus?: { allergies: string; medications: string; diagnoses: string };
  drafts: DraftRx[];
  orderId?: string;
  orderAlerts: { severity: string; type: string; description: string }[];
  acknowledged: string[]; // alert keys the clinician has explicitly acknowledged
  log: LogEntry[];
  error?: string;
};

export const emptyCaseData = (): CaseData => ({ record: [], drafts: [], orderAlerts: [], acknowledged: [], log: [] });
