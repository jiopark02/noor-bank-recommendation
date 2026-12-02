"use client";

import type { CompositionSide } from "@/lib/planView";

// Bars are drawn with plain blocks and the design tokens only. Every value a
// bar stands for is also written out as text, on screen or for screen
// readers, so nothing depends on hovering.

function width(percent: number): { width: string } {
  return { width: `${Math.max(0, Math.min(100, percent))}%` };
}

/** One side of what the user owns and owes: its total, its bar, its parts. */
export function BalanceSide({ side, fill }: { side: CompositionSide; fill: "own" | "owe" }) {
  return (
    <div className="mt-5">
      <p className="font-ui text-[15px] text-ui-ink">{side.heading}</p>
      <div className="mt-2 h-3 w-full rounded-ui-sm bg-ui-surface overflow-hidden" aria-hidden="true">
        <div
          className={`h-full rounded-ui-sm ${fill === "own" ? "bg-ui-ink" : "bg-ui-chart2"}`}
          style={width(side.barPercent)}
        />
      </div>
      <dl className="mt-2">
        {side.parts.map((part) => (
          <div key={part.label} className="flex justify-between py-1 font-ui text-[14px]">
            <dt className="text-ui-muted">{part.label}</dt>
            <dd className="text-ui-ink ui-amount">{part.amount}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
