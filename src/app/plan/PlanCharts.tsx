"use client";

import type { ReactNode } from "react";
import type { BreakdownLine } from "@/lib/bankSummaryView";
import type { CompositionPart, CompositionSide } from "@/lib/planView";
import type { SheetRow } from "./planSheet";

// The plan sheet's building blocks. Bars are drawn with plain blocks and the
// design tokens only. Every value a bar stands for is also written out as
// text, on screen or for screen readers, so nothing depends on hovering.
// Nothing here decides what to say: every sentence and amount comes from
// planSheet.ts.

function width(percent: number): { width: string } {
  return { width: `${Math.max(0, Math.min(100, percent))}%` };
}

/** A cell of the sheet: a thin frame and its title, drawn whether or not it has data. */
export function Cell({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="rounded-ui-lg border border-ui-line px-4 py-4">
      <h3 className="font-ui text-[14px] text-ui-muted">{heading}</h3>
      {children}
    </section>
  );
}

/** A sentence in a cell in place of a figure. */
export function CellLine({ line }: { line: string }) {
  return <p className="mt-2 font-ui text-[15px] text-ui-ink">{line}</p>;
}

/** A muted sentence under a cell's figures. */
export function CellNote({ note }: { note: string }) {
  return <p className="mt-2 font-ui text-[13px] text-ui-muted">{note}</p>;
}

/** One side of what the user owns and owes: its total, its bar, its parts. */
export function BalanceSide({ side, fill }: { side: CompositionSide; fill: "own" | "owe" }) {
  return (
    <div className="mt-3">
      <p className="font-ui text-[15px] text-ui-ink">{side.heading}</p>
      <div className="mt-2 h-3 w-full rounded-ui-sm bg-ui-surface overflow-hidden" aria-hidden="true">
        <div
          className={`h-full rounded-ui-sm ${fill === "own" ? "bg-ui-ink" : "bg-ui-chart2"}`}
          style={width(side.barPercent)}
        />
      </div>
      <PartList parts={side.parts} />
    </div>
  );
}

/** The parts of a side, label and amount on one line each. */
export function PartList({ parts }: { parts: CompositionPart[] }) {
  return (
    <dl className="mt-2">
      {parts.map((part) => (
        <div key={part.label} className="flex justify-between gap-3 py-1 font-ui text-[14px]">
          <dt className="text-ui-muted">{part.label}</dt>
          <dd className="text-ui-ink ui-amount">{part.amount}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A label and its amount, set apart as the line a group of parts adds up to. */
export function TotalRow({ row }: { row: SheetRow }) {
  return (
    <div className="flex justify-between gap-3 py-1 font-ui text-[15px] text-ui-ink">
      <span>{row.label}</span>
      <span className="ui-amount">{row.amount}</span>
    </div>
  );
}

/** One line of what the summary sent: its words, the taken-away mark when it has one, its amount. */
export function AmountLine({ line, strong = false }: { line: BreakdownLine; strong?: boolean }) {
  return (
    <li
      className={`flex justify-between gap-3 py-1 font-ui ${strong ? "text-[15px] text-ui-ink" : "text-[14px] text-ui-muted"}`}
    >
      <span>{line.label}</span>
      <span className="ui-amount shrink-0 text-ui-ink">
        {line.takenAway !== undefined && (
          <>
            <span aria-hidden="true">{line.takenAway.shown}</span>
            <span className="sr-only">{line.takenAway.spoken}</span>
          </>
        )}
        {line.amount}
      </span>
    </li>
  );
}
