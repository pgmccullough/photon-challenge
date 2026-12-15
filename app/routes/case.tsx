import { useEffect, useState } from "react";
import { Link, data, useFetcher, useRevalidator } from "react-router";
import { PhotonOrderCard } from "~/components/PhotonEmbed";
import { Badge, Section, StatusPill, btnGhost, btnPrimary } from "~/components/ui";
import { intakeById, intakeName } from "~/data/intakes";
import { getCase, resetCase } from "~/lib/db.server";
import { acknowledge, chooseOption, choosePatient, confirmSent, liveCase, processCase, skipItem } from "~/lib/pipeline.server";
import { recordGaps, requiredAcks } from "~/lib/review";
import type { ApiCall, CaseData, LogEntry, RecordItem } from "~/lib/types";
import type { Route } from "./+types/case";

export const meta = ({ loaderData }: Route.MetaArgs) => [{ title: `${loaderData?.title ?? "Case"} · Photon challenge` }];

export async function loader({ params }: Route.LoaderArgs) {
  const intake = intakeById(params.intakeId);
  const row = await getCase(params.intakeId);
  if (!intake || !row) throw data("Not found", { status: 404 });
  // While the agent works, read its in-memory progress so each step shows up as it happens.
  const live = liveCase(params.intakeId);
  const d = live ?? row.data;
  const p = d.extraction?.patient;
  return {
    intake,
    status: live ? ("processing" as const) : row.status,
    data: d,
    title: p ? `${p.firstName} ${p.lastName}` : intakeName(intake),
    photon: { clientId: process.env.VITE_PHOTON_APP_CLIENT_ID!, organization: process.env.PHOTON_ORG_ID || undefined },
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const f = await request.formData();
  const id = params.intakeId;
  const s = (k: string) => String(f.get(k) ?? "");
  switch (f.get("intent")) {
    case "run":
      if (!liveCase(id)) {
        await resetCase(id);
        void processCase(id); // runs in the background; the page polls while it works
      }
      break;
    case "choose":
      await chooseOption(id, s("key"), s("value"));
      break;
    case "skip":
      await skipItem(id, s("key"));
      break;
    case "ack":
      await acknowledge(id, s("alertKey"));
      break;
    case "patient":
      await choosePatient(id, s("value"));
      break;
    case "sent":
      await confirmSent(id);
      break;
  }
  return null;
}

export default function Case({ loaderData }: Route.ComponentProps) {
  const { intake, status, data: d, photon } = loaderData;
  const [hoverQuote, setHoverQuote] = useState<string | null>(null);
  const ex = d.extraction;
  const acks = requiredAcks(d);
  const outstanding = acks.filter((a) => !d.acknowledged.includes(a.key));
  const pendingChoices = d.record.filter((r) => r.status === "needs_choice");
  const running = status === "processing";
  const revalidator = useRevalidator();
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => revalidator.state === "idle" && revalidator.revalidate(), 800);
    return () => clearInterval(t);
  }, [running, revalidator]);

  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <Link to="/" className="text-sm text-slate-500 hover:text-slate-800">
        ← Queue
      </Link>
      <header className="mt-2 mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            {ex ? `${ex.patient.firstName} ${ex.patient.lastName}` : intakeName(intake)}
          </h1>
          {ex && (
            <p className="text-sm text-slate-600">
              {age(ex.patient.dateOfBirth)} y · {ex.patient.sex.toLowerCase()} · DOB {ex.patient.dateOfBirth} ·{" "}
              {ex.patient.phone} · {intake.visitType}
            </p>
          )}
          {ex && <p className="mt-1 text-sm text-slate-800">{ex.chiefComplaint}</p>}
        </div>
        <div className="flex items-center gap-3">
          {d.patientId && <code className="text-xs text-slate-500">{d.patientId}</code>}
          <StatusPill status={status} />
        </div>
      </header>

      <RunPanel status={status} log={d.log} />

      {d.error && (
        <div className="mb-6 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{d.error}</div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <Section title="Patient's intake" aside={<span className="text-xs text-slate-400">highlighted: text the agent used</span>}>
            <IntakeText text={intake.text} quotes={collectQuotes(d)} active={hoverQuote} />
          </Section>
        </aside>

        <div className="space-y-6" onMouseLeave={() => setHoverQuote(null)}>
          {d.patientCandidates && <PatientChoice candidates={d.patientCandidates} />}

          {ex && (
            <Section title="Agent flags">
              {ex.flags.length === 0 && <p className="text-sm text-slate-500">None.</p>}
              <ul className="space-y-2">
                {ex.flags.map((f, i) => (
                  <li
                    key={i}
                    onMouseEnter={() => setHoverQuote(f.quote)}
                    className="flex items-start justify-between gap-4 rounded-lg border border-slate-100 p-3"
                  >
                    <div className="flex gap-2 text-sm">
                      <Badge tone={f.severity === "stop" ? "red" : f.severity === "caution" ? "amber" : "slate"}>
                        {f.severity.toUpperCase()}
                      </Badge>
                      <div>
                        <p className="text-slate-800">{f.text}</p>
                        <SourceQuote quote={f.quote} />
                      </div>
                    </div>
                    {f.severity !== "info" && <AckButton alertKey={`flag:${i}`} done={d.acknowledged.includes(`flag:${i}`)} />}
                  </li>
                ))}
              </ul>
              {ex.questionsForClinician.length > 0 && (
                <div className="mt-4 text-sm">
                  <p className="font-medium text-slate-700">You may want to ask the patient:</p>
                  <ul className="mt-1 list-disc pl-5 text-slate-600">
                    {ex.questionsForClinician.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </div>
              )}
            </Section>
          )}

          {ex && (
            <Section
              title="Patient record in Photon"
              aside={
                d.listStatus && (
                  <span className="text-xs text-slate-500">
                    allergies {fmt(d.listStatus.allergies)} · meds {fmt(d.listStatus.medications)} · dx{" "}
                    {fmt(d.listStatus.diagnoses)}
                  </span>
                )
              }
            >
              <p className="mb-3 text-xs text-slate-500">
                Screening only checks what is on file. The agent sends what the patient wrote; Photon matches it to its
                catalog and never guesses. Exact matches are recorded automatically; anything else waits for you.
              </p>
              {recordGaps(d).map((g) => (
                <div key={g.list} className="mb-3 flex items-start justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                  <span>{g.text}</span>
                  <AckButton alertKey={`gap:${g.list}`} done={d.acknowledged.includes(`gap:${g.list}`)} />
                </div>
              ))}
              <ItemList items={d.record.filter((r) => r.kind !== "treatment")} onHover={setHoverQuote} />
              {ex.allergiesStatus === "none_reported" && (
                <p className="mt-2 text-xs text-slate-500">Patient reported no known drug allergies; recorded as such.</p>
              )}
            </Section>
          )}

          {ex && (
            <Section title="Proposed prescriptions">
              <div className="space-y-4">
                {ex.proposed.map((p) => {
                  const item = d.record.find((r) => r.key === `treatment:${p.key}`);
                  const draft = d.drafts.find((x) => x.key === p.key);
                  return (
                    <div key={p.key} className="rounded-lg border border-slate-200 p-4" onMouseEnter={() => setHoverQuote(p.quote)}>
                      <div className="flex items-baseline justify-between gap-4">
                        <h3 className="font-semibold text-slate-900">
                          {draft?.name ?? `${p.drug} ${p.strength} ${p.form}`}
                        </h3>
                        {draft ? (
                          <code className="text-xs text-slate-500">{draft.rxId} · draft</code>
                        ) : (
                          <Badge tone="indigo">agent proposal</Badge>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-slate-800">{p.instructions}</p>
                      <p className="text-xs text-slate-500">
                        Dispense {p.quantity} {p.unit} · {p.daysSupply} days · {p.refills} refills · for {p.indication}
                      </p>
                      <p className="mt-2 text-sm text-slate-600">
                        <span className="font-medium text-slate-700">Why: </span>
                        {p.rationale}
                      </p>
                      <SourceQuote quote={p.quote} />
                      {item && item.status !== "applied" && (
                        <div className="mt-3">
                          <ItemList items={[item]} onHover={setHoverQuote} />
                        </div>
                      )}
                      {draft && (
                        <div className="mt-3 space-y-2">
                          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                            Photon screening ({draft.alerts.length})
                          </p>
                          {(draft.advisories ?? []).map((a, i) => (
                            <div key={i} className="flex items-start justify-between gap-4 rounded-lg border-2 border-rose-300 bg-rose-50 p-3 text-sm">
                              <div className="min-w-0 flex-1">
                                <p className="font-semibold text-rose-800">Photon did not complete a safety check on this draft</p>
                                <p className="text-rose-800">Photon: “{a}”</p>
                                <p className="mt-1 text-xs text-rose-700">
                                  The empty alert list below is not a clean result. Check interactions yourself; the agent's
                                  flags above are not a substitute for screening.
                                </p>
                                {draft.evidence && (
                                  <details className="mt-2">
                                    <summary className="cursor-pointer text-xs font-medium text-rose-800 underline">
                                      Show Photon's response
                                    </summary>
                                    <p className="mt-2 text-xs text-slate-600">
                                      An integration that reads only <code>screeningAlerts</code> would show “no alerts” here.
                                    </p>
                                    <pre className="mt-1 rounded bg-slate-900 p-3 text-[11px] leading-snug whitespace-pre-wrap break-words text-slate-100">
                                      {JSON.stringify({ prescription: { id: draft.rxId, screeningAlerts: draft.evidence.screeningAlerts }, changes: draft.evidence.changes }, null, 2)}
                                    </pre>
                                  </details>
                                )}
                              </div>
                              <AckButton alertKey={`advisory:${p.key}:${i}`} done={d.acknowledged.includes(`advisory:${p.key}:${i}`)} />
                            </div>
                          ))}
                          {draft.alerts.length === 0 && !(draft.advisories ?? []).length && (
                            <p className="text-sm text-slate-500">No alerts against what is on file.</p>
                          )}
                          {draft.alerts.map((a, i) => (
                            <AlertRow key={i} alert={a} alertKey={`alert:${p.key}:${i}`} done={d.acknowledged.includes(`alert:${p.key}:${i}`)} />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {d.orderAlerts.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Order-level interactions</p>
                    {d.orderAlerts.map((a, i) => (
                      <AlertRow key={i} alert={a} alertKey={`order:${i}`} done={d.acknowledged.includes(`order:${i}`)} />
                    ))}
                  </div>
                )}
              </div>
            </Section>
          )}

          <Section title="Sign and send">
            {status === "sent" ? (
              <p className="text-sm text-slate-700">
                Sent. Photon texted the patient a link to choose a pharmacy. Order <code>{d.orderId}</code>.
              </p>
            ) : pendingChoices.length > 0 ? (
              <p className="text-sm text-slate-600">
                Confirm {pendingChoices.length} catalog match(es) above. Prescriptions are drafted only once the record is
                complete, so screening sees it.
              </p>
            ) : !d.orderId ? (
              <p className="text-sm text-slate-600">No draft order yet.</p>
            ) : outstanding.length > 0 ? (
              <div className="text-sm text-slate-700">
                <p>Acknowledge each of these before signing ({acks.length - outstanding.length} of {acks.length} done):</p>
                <ul className="mt-2 list-disc pl-5 text-slate-600">
                  {outstanding.map((a) => (
                    <li key={a.key}>{a.label}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <SignPanel orderId={d.orderId} photon={photon} />
            )}
          </Section>

        </div>
      </div>
    </main>
  );
}

const ACTOR: Record<LogEntry["actor"], { label: string; className: string }> = {
  agent: { label: "Claude", className: "bg-indigo-100 text-indigo-800" },
  app: { label: "App", className: "bg-slate-200 text-slate-700" },
  photon: { label: "Photon", className: "bg-white text-slate-900 ring-1 ring-slate-400" },
  clinician: { label: "You", className: "bg-amber-100 text-amber-900" },
};

/** The agent's run, step by step. Live while it works; stays on the page afterwards (collapsible). */
function RunPanel({ status, log }: { status: string; log: LogEntry[] }) {
  const fetcher = useFetcher();
  const starting = fetcher.state !== "idle";
  const running = status === "processing";
  const fresh = status === "new" && !running;
  const start = log.length ? new Date(log[0].at).getTime() : 0;
  // The run ends at the last entry written before the clinician's first action.
  const firstHuman = log.findIndex((l) => l.actor === "clinician");
  const runLog = firstHuman === -1 ? log : log.slice(0, firstHuman);
  const runEnd = runLog.length ? new Date(runLog[runLog.length - 1].at).getTime() : start;
  const stopped = status === "error";
  const heading = fresh
    ? "This intake hasn't been processed yet"
    : running
      ? "The agent is working on this intake"
      : stopped
        ? "The agent stopped"
        : `Agent run · ${((runEnd - start) / 1000).toFixed(1)}s`;

  return (
    <details open className="group mb-6 rounded-xl border border-indigo-200 bg-white p-5 shadow-sm">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            {!fresh && <span className="mr-1 inline-block text-slate-400 transition group-open:rotate-90">▸</span>}
            {heading}
          </h2>
          <p className="text-xs text-slate-500">
            Claude reads and suggests; the app makes every Photon call; nothing clinical is saved without an exact
            match or your confirmation.
          </p>
        </div>
        {fresh && (
          <fetcher.Form method="post">
            <button name="intent" value="run" disabled={starting} className={btnPrimary}>
              {starting ? "Starting…" : "Run agent"}
            </button>
          </fetcher.Form>
        )}
        {!fresh && !running && <RunAgainButton />}
      </summary>
      {!fresh && (
        <div className={`mt-4 ${running ? "" : "max-h-[32rem] overflow-y-auto pr-2"}`}>
          <Timeline log={log} running={running} />
        </div>
      )}
    </details>
  );
}

function RunAgainButton() {
  const fetcher = useFetcher();
  return (
    <fetcher.Form
      method="post"
      onSubmit={(e) => {
        if (!confirm("Run the agent again from the intake? Your choices on this case are cleared.")) e.preventDefault();
      }}
    >
      <button name="intent" value="run" disabled={fetcher.state !== "idle"} className="text-xs text-slate-500 underline hover:text-slate-800">
        Run agent again
      </button>
    </fetcher.Form>
  );
}

/** Each step with who did it and how long it took. The newest step spins while the agent is still running. */
function Timeline({ log, running }: { log: LogEntry[]; running: boolean }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [running]);
  if (!log.length) return <p className="text-sm text-slate-500">Starting…</p>;
  const start = new Date(log[0].at).getTime();
  return (
    <div>
      <ol className="space-y-1.5 text-sm">
        {log.map((l, i) => {
          const t = new Date(l.at).getTime();
          const isLast = i === log.length - 1;
          const started = l.text.endsWith("…");
          const end = isLast ? (running ? Date.now() : t) : new Date(log[i + 1].at).getTime();
          const active = running && isLast;
          return (
            <li key={i} className="flex items-start gap-3">
              <span className="w-12 shrink-0 pt-0.5 text-right font-mono text-xs text-slate-400">
                +{((t - start) / 1000).toFixed(1)}s
              </span>
              <span className={`w-16 shrink-0 rounded px-1.5 py-0.5 text-center text-xs font-medium ${ACTOR[l.actor].className}`}>
                {ACTOR[l.actor].label}
              </span>
              <div className={`min-w-0 flex-1 ${started ? "text-slate-500" : "text-slate-800"}`}>
                {active && <Spinner />}
                {l.text}
                {started && (active || end - t >= 300) && (
                  <span className="ml-2 font-mono text-xs text-slate-400">{((end - t) / 1000).toFixed(1)}s</span>
                )}
                {l.calls?.length ? <RawCalls calls={l.calls} /> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The API calls behind a timeline entry, exactly as sent and received. */
function RawCalls({ calls }: { calls: ApiCall[] }) {
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-xs text-indigo-700 hover:underline">
        Raw data · {calls.map((c) => (c.service === "claude" ? "Claude" : "Photon")).join(" + ")}
      </summary>
      <div className="mt-2 space-y-3">
        {calls.map((c, i) => (
          <div key={i} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="font-mono text-xs text-slate-600">
              {c.service === "claude" ? "Claude" : "Photon"} · {c.label} · {c.ms} ms
            </p>
            <div className="mt-2 grid gap-2 xl:grid-cols-2">
              <JsonBlock title="Sent" value={c.sent} />
              <JsonBlock title="Received" value={c.received} />
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function JsonBlock({ title, value }: { title: string; value: unknown }) {
  // A GraphQL request reads better with its query as text, not one escaped JSON string.
  const gql = !!value && typeof value === "object" && typeof (value as { query?: unknown }).query === "string";
  const { query, ...rest } = (gql ? value : {}) as { query?: string };
  const pre = "max-h-80 overflow-auto rounded bg-slate-900 p-2 text-[11px] leading-snug whitespace-pre-wrap break-words text-slate-100";
  return (
    <div className="min-w-0">
      <p className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{title}</p>
      {gql && <pre className={`${pre} mb-1 text-sky-200`}>{query!.trim()}</pre>}
      <pre className={pre}>{JSON.stringify(gql ? rest : value, null, 2)}</pre>
    </div>
  );
}

function Spinner() {
  return (
    <span
      aria-label="working"
      className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-indigo-300 border-t-indigo-700 align-[-1px]"
    />
  );
}

function SignPanel({ orderId, photon }: { orderId: string; photon: { clientId: string; organization?: string } }) {
  const fetcher = useFetcher();
  return (
    <div>
      <p className="mb-3 text-sm text-slate-600">
        Everything is acknowledged. Review each prescription in Prescribe, click <b>Add</b> to sign it, then send. Only a
        signed-in prescriber can sign; the agent never can.
      </p>
      <div className="rounded-lg border border-slate-200 p-4">
        <PhotonOrderCard
          config={photon}
          orderId={orderId}
          onSent={() => fetcher.submit({ intent: "sent" }, { method: "post" })}
        />
      </div>
    </div>
  );
}

function ItemList({ items, onHover }: { items: RecordItem[]; onHover: (q: string) => void }) {
  if (!items.length) return <p className="text-sm text-slate-500">Nothing to record.</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {items.map((item) => (
        <li key={item.key} className="py-3" onMouseEnter={() => onHover(item.quote)}>
          <RecordRow item={item} />
        </li>
      ))}
    </ul>
  );
}

/** The patient's own words a fact came from, shown right under it. Hovering also highlights it in the intake. */
function SourceQuote({ quote }: { quote: string }) {
  if (!quote) return null;
  return (
    <p className="mt-0.5 text-xs text-slate-500">
      <span className="text-slate-400">Patient wrote: </span>
      <q className="italic">{quote}</q>
    </p>
  );
}

function RecordRow({ item }: { item: RecordItem }) {
  const fetcher = useFetcher();
  const busy = fetcher.state !== "idle";
  const [picked, setPicked] = useState(item.recommendation?.value ?? "");
  return (
    <div className="text-sm">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="w-20 shrink-0 text-xs uppercase tracking-wide text-slate-400">{item.kind}</span>
          <div>
            <span className="text-slate-900">{item.label}</span>
            {item.resolved && item.resolved.displayName !== item.label && (
              <span className="text-slate-500"> → {item.resolved.displayName}</span>
            )}
            <SourceQuote quote={item.quote} />
          </div>
        </div>
        {item.status === "applied" &&
          (item.resolved?.by === "agent-code" ? (
            <Badge tone="amber">Recorded · agent's ICD-10 code, check it</Badge>
          ) : (
            <Badge tone="green">{item.resolved?.by === "clinician" ? "Recorded · you confirmed" : "Recorded · exact match"}</Badge>
          ))}
        {item.status === "rejected" && <Badge tone="red">Not recorded</Badge>}
        {item.status === "skipped" && <Badge tone="slate">Left out</Badge>}
        {item.status === "needs_choice" && <Badge tone="amber">Needs your choice</Badge>}
      </div>
      {item.status === "rejected" && item.photonReason && (
        <p className="mt-1 pl-22 text-xs text-rose-700">Photon: {item.photonReason}</p>
      )}
      {item.status === "needs_choice" && (
        <fetcher.Form method="post" className="mt-2 rounded-lg bg-slate-50 p-3">
          <input type="hidden" name="key" value={item.key} />
          {item.photonReason && <p className="mb-2 text-xs text-slate-500">Photon: {item.photonReason}</p>}
          {item.recommendation ? (
            <p className="mb-2 text-xs text-indigo-800">
              <b>Agent suggests</b> {item.options?.find((o) => o.value === item.recommendation!.value)?.displayName}:{" "}
              {item.recommendation.why}
            </p>
          ) : (
            <p className="mb-2 text-xs text-slate-500">The agent found no option that fits. Choose one, or leave it out.</p>
          )}
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {item.options?.map((o) => (
              <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-white">
                <input type="radio" name="value" value={o.value} checked={picked === o.value} onChange={() => setPicked(o.value)} />
                <span className="text-slate-800">{o.displayName}</span>
                {o.matchType === "EXACT_NAME_MATCH" && <Badge tone="slate">exact name</Badge>}
                {item.recommendation?.value === o.value && <Badge tone="indigo">suggested</Badge>}
              </label>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <button name="intent" value="choose" disabled={busy || !picked} className={btnPrimary}>
              {busy ? "Saving…" : "Confirm"}
            </button>
            <button name="intent" value="skip" disabled={busy} className={btnGhost}>
              Leave out
            </button>
          </div>
        </fetcher.Form>
      )}
    </div>
  );
}

function AlertRow({ alert, alertKey, done }: { alert: { severity: string; type: string; description: string }; alertKey: string; done: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-rose-100 bg-rose-50/60 p-3 text-sm">
      <div className="flex gap-2">
        <Badge tone={alert.severity === "MAJOR" ? "red" : alert.severity === "MODERATE" ? "amber" : "slate"}>
          {alert.severity} · {alert.type}
        </Badge>
        <span className="text-slate-800">{alert.description}</span>
      </div>
      <AckButton alertKey={alertKey} done={done} />
    </div>
  );
}

function AckButton({ alertKey, done }: { alertKey: string; done: boolean }) {
  const fetcher = useFetcher();
  if (done || fetcher.state !== "idle") return <span className="shrink-0 text-xs font-medium text-emerald-700">✓ Acknowledged</span>;
  return (
    <fetcher.Form method="post" className="shrink-0">
      <input type="hidden" name="alertKey" value={alertKey} />
      <button name="intent" value="ack" className={btnGhost}>
        Acknowledge
      </button>
    </fetcher.Form>
  );
}

function PatientChoice({ candidates }: { candidates: { displayName: string; value: string }[] }) {
  const fetcher = useFetcher();
  return (
    <Section title="Which patient is this?">
      <p className="mb-3 text-sm text-slate-600">
        Photon found existing patients who could match and won't guess. Pick one; the agent continues from there.
      </p>
      <div className="flex flex-wrap gap-2">
        {candidates.map((c) => (
          <fetcher.Form method="post" key={c.value}>
            <input type="hidden" name="value" value={c.value} />
            <button name="intent" value="patient" className={btnGhost}>
              {c.displayName}
            </button>
          </fetcher.Form>
        ))}
      </div>
    </Section>
  );
}

function IntakeText({ text, quotes, active }: { text: string; quotes: string[]; active: string | null }) {
  // Mark every span the agent quoted; the one under the pointer is highlighted strongly.
  const marks: { start: number; end: number; quote: string }[] = [];
  const lower = text.toLowerCase();
  for (const q of quotes) {
    const i = lower.indexOf(q.toLowerCase());
    if (i >= 0 && !marks.some((m) => i < m.end && i + q.length > m.start)) marks.push({ start: i, end: i + q.length, quote: q });
  }
  marks.sort((a, b) => a.start - b.start);
  const parts: React.ReactNode[] = [];
  let at = 0;
  marks.forEach((m, k) => {
    parts.push(text.slice(at, m.start));
    const on = active && active.toLowerCase() === m.quote.toLowerCase();
    parts.push(
      <mark key={k} className={on ? "rounded bg-amber-300 text-slate-900" : "rounded bg-indigo-50 text-slate-900"}>
        {text.slice(m.start, m.end)}
      </mark>,
    );
    at = m.end;
  });
  parts.push(text.slice(at));
  return <pre className="font-sans text-sm leading-relaxed whitespace-pre-wrap text-slate-700">{parts}</pre>;
}

function collectQuotes(d: CaseData) {
  const ex = d.extraction;
  if (!ex) return [];
  return [
    ...ex.flags.map((f) => f.quote),
    ...ex.proposed.map((p) => p.quote),
    ...d.record.map((r) => r.quote),
  ].filter(Boolean);
}

const fmt = (s: string) => s.toLowerCase().replace(/_/g, " ");
function age(dob: string) {
  const b = new Date(dob);
  const n = new Date();
  return n.getFullYear() - b.getFullYear() - (n < new Date(n.getFullYear(), b.getMonth(), b.getDate()) ? 1 : 0);
}
