"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { BreakdownLine, DashboardStatus, KeepBreakdown } from "@/lib/bankSummaryView";
import SafetyFloorPicker from "./SafetyFloorPicker";

// The card's background and dot follow its state; no border. Every string
// comes from dashboardStatus; this file only lays them out.
const SURFACE: Record<DashboardStatus["kind"], string> = {
  short: "bg-ui-dangerSoft",
  free: "bg-ui-accentSoft/40",
  nothing: "bg-ui-surface",
  held_back: "bg-ui-surface",
};

const DOT: Record<DashboardStatus["kind"], string> = {
  short: "bg-ui-danger",
  free: "bg-ui-accent",
  nothing: "bg-ui-chart2",
  held_back: "bg-ui-chart2",
};

/**
 * One row of the breakdown, with the mark the line carries when its amount is
 * taken away. `children`, when given, is drawn under the row's words and
 * amount, inside the same list item.
 */
function Row({ line, sub, children }: { line: BreakdownLine; sub: boolean; children?: ReactNode }) {
  return (
    <li className={sub ? "pl-3 text-[13px] text-ui-muted" : "text-[14px] text-ui-ink"}>
      <div className="flex items-baseline justify-between gap-3">
        <span>{line.label}</span>
        <span className="ui-amount shrink-0">
          {line.takenAway !== undefined && (
            <>
              <span aria-hidden="true">{line.takenAway.shown}</span>
              <span className="sr-only">{line.takenAway.spoken}</span>
            </>
          )}
          {line.amount}
        </span>
      </div>
      {children}
    </li>
  );
}

/**
 * What the status line opens to: the whole breakdown, or, when nothing is free
 * to spend, only the safety floor's line. `spendableCents` is for the choice of
 * floor to compare with; it is not drawn from here.
 */
interface Opening {
  breakdown: KeepBreakdown | null;
  kept: BreakdownLine[];
  spendableCents: number;
}

function openingOf(status: DashboardStatus): Opening | null {
  if (status.kind === "held_back") return null;
  if (status.kind === "nothing") {
    const floor = status.floor;
    return floor === null
      ? null
      : { breakdown: null, kept: [floor.line], spendableCents: floor.spendableCents };
  }
  const breakdown = status.breakdown;
  return breakdown === null
    ? null
    : { breakdown, kept: breakdown.kept, spendableCents: breakdown.spendable.cents };
}

/**
 * How the figure was reached: the lines keepBreakdown gives, in its order, or
 * the safety floor's line alone when there is no breakdown. The line that
 * carries the floor in use (the safety floor's) also draws the choice of floor
 * under it; no other line does. That line keeps its place in the list in both
 * forms, so a save that turns one into the other leaves the choice, and what
 * it says about the save, on the screen.
 */
function Breakdown({
  opening,
  onFloorSaved,
}: {
  opening: Opening;
  onFloorSaved: (mode: "quiet") => Promise<boolean>;
}) {
  const { breakdown, kept, spendableCents } = opening;
  return (
    <div className="px-4 pb-4 pl-9">
      <ul className="space-y-1">
        {breakdown !== null && <Row line={breakdown.spendable} sub={false} />}
        {breakdown !== null && breakdown.approvedMoves !== null && (
          <Row line={breakdown.approvedMoves} sub={false} />
        )}
        {breakdown !== null && <Row line={breakdown.keptBack} sub={false} />}
        {kept.map((line) => (
          <Row key={line.label} line={line} sub={breakdown !== null}>
            {line.floor !== undefined && (
              <SafetyFloorPicker
                floor={line.floor}
                spendableCents={spendableCents}
                onSaved={onFloorSaved}
              />
            )}
          </Row>
        ))}
      </ul>
      {breakdown !== null && (
        <>
          <ul className="mt-2 border-t border-ui-line pt-2">
            <Row line={breakdown.result} sub={false} />
          </ul>
          <p className="mt-2 text-[13px] text-ui-muted">{breakdown.note}</p>
        </>
      )}
    </div>
  );
}

/**
 * The status card at the top of the dashboard: one dot and one line. When
 * the status carries a breakdown, the status line opens it; when nothing is
 * free to spend it opens the safety floor alone. A short status carries, and a
 * free one may carry, one link row to where the move can be made; it only goes
 * somewhere, it changes nothing. What is opened offers the choice of safety
 * floor on the floor's own line (SafetyFloorPicker); `onFloorSaved` is called
 * after a save, for the screen to read the figures again without dropping
 * what it shows, and answers whether they are now up to date.
 */
export default function StatusCard({
  status,
  onFloorSaved,
}: {
  status: DashboardStatus;
  onFloorSaved: (mode: "quiet") => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const opening = openingOf(status);
  const action =
    status.kind === "short" ? status.action : status.kind === "free" ? status.action ?? null : null;

  const head = (
    <>
      <span aria-hidden="true" className={`mt-3 h-2 w-2 shrink-0 rounded-full ${DOT[status.kind]}`} />
      <span className="font-display text-[24px] leading-snug text-ui-ink">{status.line}</span>
    </>
  );

  return (
    <div className={`rounded-ui-lg ${SURFACE[status.kind]}`}>
      {opening !== null ? (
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
      {opening !== null && open && <Breakdown opening={opening} onFloorSaved={onFloorSaved} />}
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
