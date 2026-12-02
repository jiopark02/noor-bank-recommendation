"use client";

import { useState } from "react";
import {
  SPENDING_SERIES,
  selectedSpendingRow,
  type SpendingRow,
  type SpendingSeriesKey,
} from "@/lib/planView";

// Bars are drawn with plain blocks and the design tokens only. Every value a
// bar stands for is also written out as text, on screen or for screen
// readers, so nothing depends on hovering.

const SERIES_FILL: Record<SpendingSeriesKey, string> = {
  essentialCents: "bg-ui-ink",
  lumpyCents: "bg-white border border-ui-line",
  discretionaryCents: "bg-ui-chart3",
  debtPaymentsCents: "bg-ui-chart2",
};

function height(percent: number): { height: string } {
  return { height: `${Math.max(0, Math.min(100, percent))}%` };
}

/**
 * The spending chart: one stacked column per month, each a button that
 * chooses the month, and the chosen month's lines below. `selected` is the
 * month chosen first. The columns share the row's width with no minimum, so
 * the months shown fit the narrowest screen; each keeps a 44px tall target.
 */
export function SpendingBars({ rows, selected }: { rows: SpendingRow[]; selected: string }) {
  const [month, setMonth] = useState(selected);
  const current = selectedSpendingRow(rows, month);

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
      <div className="mt-4 flex items-end gap-1">
        {rows.map((row) => {
          const pressed = row.month === current.month;
          return (
            <button
              key={row.month}
              type="button"
              aria-pressed={pressed}
              aria-label={row.label}
              onClick={() => setMonth(row.month)}
              className={`flex-1 min-w-0 min-h-[44px] flex flex-col items-center gap-1.5 pt-1 pb-1 border-b-2 ${
                pressed ? "border-ui-ink" : "border-transparent"
              }`}
            >
              <span className="w-full max-w-[32px] h-32 flex flex-col-reverse" aria-hidden="true">
                {row.bars.map((segment) => (
                  <span key={segment.key} className={`block w-full ${SERIES_FILL[segment.key]}`} style={height(segment.percent)} />
                ))}
              </span>
              <span className={`font-ui text-[12px] ${pressed ? "text-ui-ink" : "text-ui-muted"}`}>{row.shortLabel}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-4 border-t border-ui-line pt-3" aria-live="polite">
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-ui text-[15px] text-ui-ink">{current.label}</p>
          <p className="font-ui text-[15px] text-ui-ink text-right ui-amount">{current.total}</p>
        </div>
        {current.detail.length > 0 && (
          <ul className="mt-2">
            {current.detail.map((line) => (
              <li key={line.key} className="flex items-start justify-between gap-3 py-1">
                <span className="flex items-center gap-2 font-ui text-[13px] text-ui-muted">
                  <span className={`inline-block w-3 h-3 shrink-0 rounded-ui-sm ${SERIES_FILL[line.key]}`} aria-hidden="true" />
                  {line.label}
                </span>
                <span className="font-ui text-[13px] text-ui-ink text-right ui-amount">{line.amount}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ul className="sr-only">
        {rows.map((row) => (
          <li key={row.month}>{row.srText}</li>
        ))}
      </ul>
    </div>
  );
}
