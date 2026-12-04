"use client";

import { useState } from "react";
import Link from "next/link";
import type { DashboardStatus } from "@/lib/bankSummaryView";

// The card's background and dot follow its state; no border. Every string
// comes from dashboardStatus; this file only lays them out.
const SURFACE: Record<DashboardStatus["kind"], string> = {
  short: "bg-ui-dangerSoft",
  free: "bg-ui-accentSoft/40",
  held_back: "bg-ui-surface",
};

const DOT: Record<DashboardStatus["kind"], string> = {
  short: "bg-ui-danger",
  free: "bg-ui-accent",
  held_back: "bg-ui-chart2",
};

/**
 * The status card at the top of the dashboard: one dot and one line. When
 * the status carries a cushion line, the status line opens it. A short
 * status may carry one link row to where the move can be made; it only goes
 * somewhere, it changes nothing.
 */
export default function StatusCard({ status }: { status: DashboardStatus }) {
  const [open, setOpen] = useState(false);
  const cushion = status.kind === "held_back" ? null : status.cushion;
  const action = status.kind === "short" ? status.action : null;

  const head = (
    <>
      <span aria-hidden="true" className={`mt-3 h-2 w-2 shrink-0 rounded-full ${DOT[status.kind]}`} />
      <span className="font-display text-[24px] leading-snug text-ui-ink">{status.line}</span>
    </>
  );

  return (
    <div className={`rounded-ui-lg ${SURFACE[status.kind]}`}>
      {cushion !== null ? (
        <button
          type="button"
          onClick={() => setOpen((was) => !was)}
          aria-expanded={open}
          className="flex w-full min-h-[44px] items-start gap-3 px-4 py-4 text-left"
        >
          {head}
        </button>
      ) : (
        <div className="flex items-start gap-3 px-4 py-4">{head}</div>
      )}
      {cushion !== null && open && <p className="px-4 pb-4 pl-9 text-[14px] text-ui-muted">{cushion}</p>}
      {action !== null && (
        <Link
          href={action.href}
          className="flex min-h-[44px] items-center gap-3 border-t border-ui-line px-4 py-3 text-[15px] text-ui-ink"
        >
          <svg aria-hidden="true" className="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4" />
          </svg>
          <span className="flex-1">{action.label}</span>
          <svg aria-hidden="true" className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </Link>
      )}
    </div>
  );
}
