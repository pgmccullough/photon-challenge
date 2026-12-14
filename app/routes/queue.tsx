import { useEffect } from "react";
import { Form, Link, useFetcher, useRevalidator } from "react-router";
import { PhotonSignInHandler } from "~/components/PhotonEmbed";
import { StatusPill, btnGhost, btnPrimary } from "~/components/ui";
import { INTAKES } from "~/data/intakes";
import { listCases, resetAll, resetCase } from "~/lib/db.server";
import { processCase } from "~/lib/pipeline.server";
import { outstandingAcks } from "~/lib/review";
import type { Route } from "./+types/queue";

export const meta = () => [{ title: "Rx queue · Photon challenge" }];

export async function loader() {
  const rows = await listCases();
  const byId = new Map(rows.map((r) => [r.intakeId, r]));
  return {
    photon: { clientId: process.env.VITE_PHOTON_APP_CLIENT_ID!, organization: process.env.PHOTON_ORG_ID || undefined },
    items: INTAKES.map((i) => {
      const row = byId.get(i.id)!;
      const d = row.data;
      const name = d.extraction
        ? `${d.extraction.patient.firstName} ${d.extraction.patient.lastName}`
        : (i.text.match(/Name:\s*(.+)/)?.[1] ?? i.id);
      return {
        id: i.id,
        name,
        visitType: i.visitType,
        submittedAt: i.submittedAt,
        status: row.status,
        pendingChoices: d.record.filter((r) => r.status === "needs_choice").length,
        stopFlags: d.extraction?.flags.filter((f) => f.severity === "stop").length ?? 0,
        alerts: d.drafts.reduce((n, x) => n + x.alerts.length, 0) + d.orderAlerts.length,
        toAcknowledge: outstandingAcks(d).length,
        proposed: d.extraction?.proposed.map((p) => p.drug).join(", ") ?? "",
      };
    }),
  };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const intent = form.get("intent");
  const id = String(form.get("id") ?? "");
  if (intent === "run") void processCase(id); // background: the page polls while it works
  if (intent === "run-all") {
    const rows = await listCases();
    for (const r of rows) if (r.status === "new") void processCase(r.intakeId);
  }
  if (intent === "reset") await resetCase(id);
  if (intent === "reset-all") await resetAll();
  return null;
}

export default function Queue({ loaderData }: Route.ComponentProps) {
  const { items, photon } = loaderData;
  const revalidator = useRevalidator();
  const working = items.some((i) => i.status === "processing");
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => revalidator.revalidate(), 2000);
    return () => clearInterval(t);
  }, [working, revalidator]);

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <PhotonSignInHandler config={photon} />
      <header className="mb-8 flex items-end justify-between gap-6">
        <div>
          <p className="text-sm font-medium text-indigo-700">Async clinic · Neutron sandbox</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-slate-900">Prescription review queue</h1>
          <p className="mt-2 max-w-2xl text-slate-600">
            An agent reads each intake, builds the patient's record in Photon and drafts the prescriptions. You confirm
            what it couldn't match exactly, clear the safety flags, then sign and send in Photon's Prescribe.
          </p>
        </div>
        <Form method="post" className="flex shrink-0 gap-2">
          <button name="intent" value="run-all" className={btnPrimary}>
            Run agent on new intakes
          </button>
          <button name="intent" value="reset-all" className={btnGhost}>
            Reset demo
          </button>
        </Form>
      </header>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Patient</th>
              <th className="px-4 py-3">Visit</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Waiting on you</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((i) => (
              <Row key={i.id} item={i} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-xs text-slate-500">
        Synthetic patients only. Neutron never transmits to a real pharmacy.
      </p>
    </main>
  );
}

function Row({ item: i }: { item: Route.ComponentProps["loaderData"]["items"][number] }) {
  const fetcher = useFetcher();
  const busy = fetcher.state !== "idle";
  const open = i.status !== "new" && i.status !== "processing";
  return (
    <tr className="align-top">
      <td className="px-4 py-3">
        {open ? (
          <Link to={`/cases/${i.id}`} className="font-medium text-slate-900 hover:underline">
            {i.name}
          </Link>
        ) : (
          <span className="font-medium text-slate-900">{i.name}</span>
        )}
        <div className="text-xs text-slate-500">
          {new Date(i.submittedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
        </div>
      </td>
      <td className="px-4 py-3 text-slate-700">
        {i.visitType}
        {i.proposed && <div className="text-xs text-slate-500">Agent proposes: {i.proposed}</div>}
      </td>
      <td className="px-4 py-3">
        <StatusPill status={i.status} />
      </td>
      <td className="px-4 py-3 text-xs text-slate-700">
        {i.status === "new" || i.status === "processing" ? (
          "—"
        ) : (
          <ul className="space-y-0.5">
            {i.stopFlags > 0 && <li className="font-semibold text-rose-700">{i.stopFlags} stop flag(s)</li>}
            {i.pendingChoices > 0 && <li>{i.pendingChoices} catalog match(es) to confirm</li>}
            {i.alerts > 0 && <li>{i.alerts} screening alert(s)</li>}
            {i.status !== "sent" && i.toAcknowledge > 0 && <li>{i.toAcknowledge} to acknowledge</li>}
            {i.status === "sent" && <li className="text-slate-400">done</li>}
            {i.status !== "sent" && !i.stopFlags && !i.pendingChoices && !i.alerts && !i.toAcknowledge && (
              <li className="text-slate-400">ready for your signature</li>
            )}
          </ul>
        )}
      </td>
      <td className="px-4 py-3 text-right">
        <fetcher.Form method="post" className="inline-flex gap-2">
          <input type="hidden" name="id" value={i.id} />
          {i.status === "new" && (
            <button name="intent" value="run" disabled={busy} className={btnPrimary}>
              Run agent
            </button>
          )}
          {open && (
            <Link to={`/cases/${i.id}`} className={btnPrimary}>
              Review
            </Link>
          )}
          {i.status !== "new" && i.status !== "processing" && (
            <button name="intent" value="reset" disabled={busy} className={btnGhost}>
              Reset
            </button>
          )}
        </fetcher.Form>
      </td>
    </tr>
  );
}
