"use client";

import { usePlanSummary } from "@/hooks/usePlanSummary";
import {
  CUSHION_BLOCK_TITLE,
  FLOW_BLOCK_TITLE,
  NOT_ENOUGH_HISTORY,
  PLAN_LOAD_FAILED,
  PLAN_NO_CONNECTION,
  PLAN_TRY_AGAIN,
  SPENDING_CHART_NOTE,
  SPENDING_CHART_TITLE,
  planScreen,
} from "@/lib/planView";
import { BalanceSide, SpendingBars } from "./PlanCharts";

/**
 * The plan screen's figures. Mounted only after the page has confirmed the
 * session. Every sentence comes from planScreen; this file only lays them out.
 */
export default function PlanContent() {
  const { state, retry } = usePlanSummary();

  if (state.kind === "loading") {
    return (
      <div className="flex justify-center py-12" role="status" aria-label="Loading">
        <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" />
      </div>
    );
  }

  if (state.kind === "none") {
    return <p className="mt-6 font-ui text-[15px] text-ui-ink">{PLAN_NO_CONNECTION}</p>;
  }

  if (state.kind === "failed") {
    return (
      <div className="mt-6">
        <p className="font-ui text-[15px] text-ui-ink">{PLAN_LOAD_FAILED}</p>
        <button
          type="button"
          onClick={retry}
          className="mt-4 w-full min-h-[44px] rounded-ui-lg bg-ui-ink text-white font-ui text-[15px]"
        >
          {PLAN_TRY_AGAIN}
        </button>
      </div>
    );
  }

  const screen = planScreen(state, state.timeZone);
  const { netWorth, indicators, chart } = screen;

  return (
    <div className="font-ui">
      {screen.asOf !== "" && <p className="mt-1 text-[13px] text-ui-muted">{screen.asOf}</p>}

      {screen.topNote !== null && (
        <p className="mt-6 rounded-ui-lg bg-ui-surface px-4 py-3 text-[14px] text-ui-ink">
          {screen.topNote}
        </p>
      )}

      <section className="mt-8">
        {netWorth.kind === "total" && (
          <>
            <p className="font-display text-[24px] leading-snug text-ui-ink">{netWorth.sentence}</p>
            <BalanceSide side={netWorth.own} fill="own" />
            <BalanceSide side={netWorth.owe} fill="owe" />
          </>
        )}
        {netWorth.kind === "lines" &&
          netWorth.lines.map((line, i) => (
            <p key={`${i}-${line}`} className="mt-2 text-[15px] text-ui-ink">
              {line}
            </p>
          ))}
        {netWorth.notCounted.map((line, i) => (
          <p key={`${i}-${line}`} className="mt-2 text-[13px] text-ui-muted">
            {line}
          </p>
        ))}
      </section>

      {indicators.flow.length > 0 && (
        <section className="mt-10">
          <h2 className="font-display text-[20px] text-ui-ink">{FLOW_BLOCK_TITLE}</h2>
          {indicators.flow.map((line) => (
            <p key={line} className="mt-2 text-[15px] text-ui-ink tabular-nums">
              {line}
            </p>
          ))}
        </section>
      )}

      {(chart.kind === "rows" || chart.kind === "not_enough_history") && (
        <section className="mt-10">
          <h2 className="font-display text-[20px] text-ui-ink">{SPENDING_CHART_TITLE}</h2>
          {chart.kind === "rows" ? (
            <>
              <SpendingBars rows={chart.rows} />
              <p className="mt-3 text-[13px] text-ui-muted">{SPENDING_CHART_NOTE}</p>
            </>
          ) : (
            <p className="mt-2 text-[15px] text-ui-ink">{NOT_ENOUGH_HISTORY}</p>
          )}
        </section>
      )}

      {indicators.cushion.length > 0 && (
        <section className="mt-10">
          <h2 className="font-display text-[20px] text-ui-ink">{CUSHION_BLOCK_TITLE}</h2>
          {indicators.cushion.map((line) => (
            <p key={line} className="mt-2 text-[15px] text-ui-ink tabular-nums">
              {line}
            </p>
          ))}
        </section>
      )}
    </div>
  );
}
