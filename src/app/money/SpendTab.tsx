"use client";

import {
  NOT_ENOUGH_HISTORY,
  SPENDING_CHART_DATA_PROBLEM,
  SPENDING_CHART_NOTE,
  SPENDING_CHART_TITLE,
  type SpendingChart,
} from "@/lib/planView";
import type { SpendTabValue, TabView } from "./moneyView";
import { SpendingBars } from "./SpendingBars";
import { TabState } from "./TabState";

/**
 * The spend tab: spending by month, then recurring charges, then the display
 * window's transactions. Every string comes from spendTab and spendChart;
 * this file only lays them out. A sentence saying what is not there yet is
 * muted; one saying something could not be read keeps ink.
 */
export default function SpendTab({ tab, chart }: { tab: TabView<SpendTabValue>; chart: SpendingChart }) {
  if (tab.kind !== "ready") return <TabState tab={tab} />;
  const value = tab.value;
  const recurring = value.recurring;

  return (
    <div className="font-ui">
      {chart.kind !== "hidden" && (
        <section className="mt-6">
          <h2 className="font-display text-[20px] text-ui-ink">{SPENDING_CHART_TITLE}</h2>
          {chart.kind === "rows" && (
            <>
              <SpendingBars rows={chart.rows} selected={chart.selected} />
              <p className="mt-3 text-[13px] text-ui-muted">{SPENDING_CHART_NOTE}</p>
            </>
          )}
          {chart.kind === "no_spending" && <p className="mt-2 text-[15px] text-ui-muted">{chart.line}</p>}
          {chart.kind === "not_enough_history" && (
            <p className="mt-2 text-[15px] text-ui-muted">{NOT_ENOUGH_HISTORY}</p>
          )}
          {chart.kind === "data_problem" && (
            <p className="mt-2 text-[15px] text-ui-ink">{SPENDING_CHART_DATA_PROBLEM}</p>
          )}
        </section>
      )}

      <section className="mt-10">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-[20px] text-ui-ink">Recurring charges</h2>
          {recurring.kind === "items" && (
            <p className="text-[15px] text-ui-ink ui-amount">{recurring.total}</p>
          )}
        </div>
        {recurring.kind === "unknown" &&
          recurring.lines.map((line) => (
            <p key={line} className="mt-2 text-[15px] text-ui-ink">
              {line}
            </p>
          ))}
        {recurring.kind === "none" && (
          <p className="mt-2 text-[15px] text-ui-muted">{recurring.line}</p>
        )}
        {recurring.kind === "items" && (
          <ul className="mt-3 rounded-ui-lg border border-ui-line">
            {recurring.items.map((item) => (
              <li
                key={item.id}
                className="flex items-start justify-between gap-3 px-4 py-3 border-b border-ui-line last:border-b-0"
              >
                <div className="min-w-0">
                  <p className="text-[15px] text-ui-ink truncate">{item.label}</p>
                  {item.dateLine !== null && (
                    <p className="text-[13px] text-ui-muted">{item.dateLine}</p>
                  )}
                </div>
                <p className="text-[15px] text-ui-ink ui-amount flex-shrink-0">{item.amount}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-10">
        <h2 className="font-display text-[20px] text-ui-ink">Transactions</h2>
        <p className="mt-1 text-[13px] text-ui-muted">{value.windowLabel}</p>
        {value.missingNote !== null && (
          <p className="mt-2 text-[13px] text-ui-ink">{value.missingNote}</p>
        )}
        {value.periodNote !== null && (
          <p className="mt-2 text-[13px] text-ui-ink">{value.periodNote}</p>
        )}
        {value.transactions.kind === "unavailable" && (
          <p className="mt-3 text-[15px] text-ui-ink">{value.transactions.line}</p>
        )}
        {value.transactions.kind === "rows" && value.transactions.rows.length > 0 && (
          <ul className="mt-3 rounded-ui-lg border border-ui-line">
            {value.transactions.rows.map((row) => (
              <li
                key={row.key}
                className="flex items-start justify-between gap-3 px-4 py-3 border-b border-ui-line last:border-b-0"
              >
                <div className="min-w-0">
                  <p className="text-[15px] text-ui-ink truncate">{row.name}</p>
                  <p className="text-[13px] text-ui-muted">{row.detail}</p>
                </div>
                <p className="text-[15px] text-ui-ink ui-amount flex-shrink-0">{row.amount}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
