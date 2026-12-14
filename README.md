# Intake-to-signature review queue

A prescribing tool built on [Photon](https://rx.dev) for an asynchronous telehealth clinic. Patients submit a
written intake instead of booking a visit. An agent reads each one, builds the patient's record in Photon and drafts
the prescriptions. A clinician confirms what Photon couldn't match exactly, clears the safety flags, then signs and
sends in Photon's own Prescribe component.

Built against the Neutron sandbox with synthetic patients only.

## The problem

Async clinics run on written intakes: free text, in the patient's own words. Getting from that text to a sent
prescription takes two jobs, and both are slow for a clinician:

1. **Building the record.** Screening only checks what's on file. Photon's docs say it outright: a patient with
   an empty record gets no alerts, and that doesn't mean the drug is safe. Turning "sulfa drugs, hives from
   Bactrim" into a coded allergy is tedious, so it often gets skipped.
2. **Resolving the catalog.** Photon never guesses. When a name fits several entries it returns all of them and
   saves nothing. That's the right call, but the lists can be long and badly ordered: "urinary tract infection"
   matches 24 diagnoses, and the first is *syphilis of kidney and ureter*. "penicillin" matches 35 allergens.

The agent does the typing and the ranking. The clinician makes every decision.

## How it works

```
intake text
  └─ Claude: extract facts, each tied to a verbatim quote; propose prescriptions; raise flags
      └─ Photon: sync patient → add each allergy / med / diagnosis one at a time
          ├─ exact single match → recorded (Photon's own auto-pick rule)
          └─ ambiguous → Claude ranks Photon's options and explains its pick → clinician confirms
      └─ Photon: look up each proposed drug → same rule
  └─ once the record is complete: Photon drafts the prescriptions and the order (screened against the record)
  └─ clinician acknowledges every flag, alert and record gap
  └─ Prescribe (embedded): the clinician signs each prescription and sends the order
  └─ server confirms with Photon that the order is SUBMITTED
```

## Where AI helps and where the human decides

| AI does | The human does | Enforced by |
| - | - | - |
| Reads the intake and extracts allergies, meds, conditions with a quote for each | Checks any fact against the highlighted source | Hover a fact to see its quote in the intake |
| Ranks Photon's ambiguous catalog matches and explains its pick | Confirms or overrides each one | The suggestion is never applied on its own, and any ID Claude returns is checked against Photon's options |
| Proposes a first-line prescription with its reasoning | Decides whether to prescribe at all | Drafts are proposals; Photon never lets a machine token sign |
| Raises flags (interactions, pregnancy, red flags) and questions to ask | Acknowledges each one before signing | Prescribe is hidden until every stop/caution flag is acknowledged |
| Nothing | Signs and sends | Only a signed-in prescriber's token can sign, in Prescribe |

The record is completed **before** anything is drafted, so screening sees it.

## What I learned about Photon (and suggestions)

- **An empty alert list can mean "not screened".** In the sandbox, every draft came back with `screeningAlerts: []`
  next to an advisory change: *"Prescription screening could not be completed — screeningAlerts and status do not
  reflect a real safety check for this draft."* An integration that only reads `screeningAlerts` shows "no alerts"
  for a drug that was never checked. My first version did exactly that, on a patient taking clarithromycin and
  atorvastatin 40 mg with new leg aches. Suggestion: return `screeningAlerts: null` (or a screening status field)
  when screening didn't run, so "clean" and "unchecked" can't look the same. The review screen shows Photon's
  response verbatim under the warning ("Show Photon's response").
- **There are two kinds of empty.** A patient with no allergies or medications on file gets `screeningAlerts: []`
  and no advisory at all: screening "ran" against nothing. The tool catches this from the record itself
  (allergies or medications `NOT_DOCUMENTED`) and makes the clinician acknowledge it before signing.
- **The docs and the API disagree on drug lookup.** The docs describe `prescription` without a patient as a safe
  lookup that creates nothing. In Neutron it's rejected with "patient is required", so a lookup has to name a
  patient, and an exact match then creates a draft.
- **Drug name matching is fussy.** "Nitrofurantoin Monohydrate Macrocrystals Oral Capsule 100 MG" finds nothing,
  while the catalog's own abbreviation "Monohyd" does. Searching by ingredient and then picking by strength and
  form works well.
- **Returning patients:** adding an allergy or med that's already on file is rejected, and the call is all or
  nothing. The tool reads the patient's record first and treats existing entries as recorded.
- **Diagnosis names often miss** ("recurrent herpes labialis"). Photon's error suggests sending an ICD-10 code. The
  tool retries with the agent's code and marks the entry "agent's ICD-10 code, check it".
- **What works very well:** the `changes` model (applied / rejected / ambiguous with ready-to-resend options),
  draft continuation, and drop-in Prescribe with signing kept out of the integrator's hands.

## What I'd build next

- Per-alert acknowledgement written to Photon at signing (Photon's docs list this as planned).
- Webhooks: follow each order to pickup and flag patients who never chose a pharmacy.
- Saving the clinician's overrides as feedback, to measure how often the agent's pick is accepted.
- Templates per protocol (UTI, cold sores, refills), so common orders come from the clinic's own sigs.

## Run it

Needs [Bun](https://bun.sh) (Node 22 works too), a free Photon Neutron sandbox, and an Anthropic API key.

1. In the Neutron dashboard, **Settings → Developers**:
   - **Single Page Application** credential: add `http://localhost:3000` to its whitelisted URLs.
   - **Machine to Machine** credential: copy its client ID and secret.
2. `cp .env.example .env` and fill in:
   - `VITE_PHOTON_APP_CLIENT_ID`: the Single Page Application client ID
   - `PHOTON_BACKEND_CLIENT_ID`, `PHOTON_BACKEND_CLIENT_SECRET`: the Machine to Machine credential
   - `PHOTON_ORG_ID` (optional): your `org_…`, printed by `bun run check`
   - `ANTHROPIC_API_KEY`
3. Run:
   ```bash
   bun install
   bun run check   # verifies the Photon credential and prints your org id
   bun run dev     # http://localhost:3000
   ```
4. Click **Run agent on new intakes**, open a case, confirm the matches, acknowledge the flags, then **Sign in to
   Neutron** in the Sign and send panel to sign and send.

**Reset demo** clears the local state (SQLite file `photon-challenge.db`). Patients and drafts stay in Photon; the
tool continues existing drafts when it meets them again.

## Code map

| File | What |
| - | - |
| `app/data/intakes.ts` | Five synthetic intakes, each built to exercise a different path |
| `app/lib/agent.server.ts` | The two Claude calls (extraction, ranking), with structured output |
| `app/lib/photon.server.ts` | GraphQL client, machine-token cache, `changes` normalization, Photon's auto-pick rule |
| `app/lib/pipeline.server.ts` | The flow above, plus the clinician actions |
| `app/lib/review.ts` | What must be acknowledged before signing, and where screening is blind |
| `app/routes/queue.tsx`, `app/routes/case.tsx` | The queue and the review screen |
| `app/components/PhotonEmbed.tsx` | Prescribe (`@photonhealth/react`), loaded only in the browser |

Photon is the system of record. The local database keeps only the agent's work and the clinician's decisions, with
no second copy of the clinical record.

Claude model: `claude-opus-5-5` by default (`CLAUDE_MODEL` overrides it). Each intake costs two calls.
