"use client";

import { SPENDING_SERIES, type SpendingRow, type SpendingSeriesKey } from "@/lib/planView";

// Bars are drawn with plain blocks and the design tokens only. Every value a
// bar stands for is also written out as text, on screen or for screen
// readers, so nothing depends on hovering.

const SERIES_FILL: Record<SpendingSeriesKey, string> = {
  essentialCents: "bg-ui-ink",
  lumpyCents: "bg-white border border-ui-line",
  discretionaryCents: "bg-ui-chart3",
  debtPaymentsCents: "bg-ui-chart2",
};

function width(percent: number): { width: string } {
  return { width: `${Math.max(0, Math.min(100, percent))}%` };
}

/** The spending chart: one stacked bar per month, with the month's total. */
export function SpendingBars({ rows }: { rows: SpendingRow[] }) {
  return (
    <div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1" aria-hidden="true">
        {SPENDING_SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-2 font-ui text-[12px] text-ui-muted">
            <span className={`inline-block w-3 h-3 rounded-ui-sm ${SERIES_FILL[s.key]}`} />
            {s.label}
          </li>
        ))}
      </ul>
      <div className="mt-3">
        {rows.map((row) => (
          <div key={row.month} className="flex items-center gap-3 py-1.5">
            <span className="w-16 shrink-0 font-ui text-[13px] text-ui-muted">{row.label}</span>
            <div className="flex-1 h-3 flex rounded-ui-sm overflow-hidden" aria-hidden="true">
              {row.bars.map((segment) => (
                <div key={segment.key} className={SERIES_FILL[segment.key]} style={width(segment.percent)} />
              ))}
            </div>
            <span className="w-24 shrink-0 text-right font-ui text-[13px] text-ui-ink ui-amount">
              {row.total}
            </span>
          </div>
        ))}
      </div>
      <ul className="sr-only">
        {rows.map((row) => (
          <li key={row.month}>{row.srText}</li>
        ))}
      </ul>
    </div>
  );
}
