import type { ReactNode } from "react";
import type { CaseStatus } from "~/lib/types";

const STATUS: Record<CaseStatus, { label: string; cls: string }> = {
  new: { label: "New intake", cls: "bg-slate-100 text-slate-700" },
  processing: { label: "Agent working…", cls: "bg-indigo-100 text-indigo-800 animate-pulse" },
  needs_review: { label: "Needs your review", cls: "bg-amber-100 text-amber-900" },
  ready_to_sign: { label: "Ready to sign", cls: "bg-emerald-100 text-emerald-900" },
  sent: { label: "Sent to patient", cls: "bg-slate-800 text-white" },
  error: { label: "Stopped", cls: "bg-rose-100 text-rose-800" },
};

export function StatusPill({ status }: { status: CaseStatus }) {
  const s = STATUS[status];
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${s.cls}`}>{s.label}</span>;
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Badge({ tone, children }: { tone: "red" | "amber" | "green" | "slate" | "indigo"; children: ReactNode }) {
  const cls = {
    red: "bg-rose-100 text-rose-800",
    amber: "bg-amber-100 text-amber-900",
    green: "bg-emerald-100 text-emerald-800",
    slate: "bg-slate-100 text-slate-700",
    indigo: "bg-indigo-100 text-indigo-800",
  }[tone];
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold ${cls}`}>{children}</span>;
}

export const btn =
  "inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 disabled:cursor-not-allowed";
export const btnPrimary = `${btn} bg-slate-900 text-white hover:bg-slate-700`;
export const btnGhost = `${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
