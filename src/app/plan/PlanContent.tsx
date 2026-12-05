"use client";

import Link from "next/link";
import { usePlanSummary } from "@/hooks/usePlanSummary";
import {
  CUSHION_BLOCK_TITLE,
  FLOW_BLOCK_TITLE,
  NOT_ENOUGH_HISTORY,
  PLAN_LOAD_FAILED,
  PLAN_NO_CONNECTION,
  PLAN_TRY_AGAIN,
  planScreen,
} from "@/lib/planView";
import { BLOCK_NO_CONNECTION, DASHBOARD_CONNECT_LINK } from "@/app/dashboard/dashboardView";
import { BalanceSide } from "./PlanCharts";

// The dashboard's status block: the surface background and no border.
const STATUS_FRAME = "rounded-ui-lg bg-ui-surface px-4 py-4";

// A sentence saying a figure is not there yet is muted; a figure's sentence
// keeps ink.
function lineColour(line: string): string {
  return line === NOT_ENOUGH_HISTORY ? "text-ui-muted" : "text-ui-ink";
}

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

  // No bank connected: the same layout as the dashboard's. A status block on
  // the surface asks for a bank once and links to Money; every block the
  // screen draws with figures keeps its title and says, in one muted
  // sentence, that it shows up once a bank is connected.
  if (state.kind === "none") {
    return (
      <div className="font-ui">
        <div className={`mt-6 ${STATUS_FRAME}`}>
          <p className="text-[15px] text-ui-ink">{PLAN_NO_CONNECTION}</p>
          <Link
            href={DASHBOARD_CONNECT_LINK.href}
            className="mt-1 -mb-3 inline-flex min-h-[44px] items-center text-[15px] text-ui-ink underline underline-offset-2"
          >
            {DASHBOARD_CONNECT_LINK.label}
          </Link>
        </div>
        {[FLOW_BLOCK_TITLE, CUSHION_BLOCK_TITLE].map((title) => (
          <section key={title} className="mt-10">
            <h2 className="font-display text-[20px] text-ui-ink">{title}</h2>
            <p className="mt-2 text-[15px] text-ui-muted">{BLOCK_NO_CONNECTION}</p>
          </section>
        ))}
      </div>
    );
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
  const { netWorth, indicators } = screen;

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
            {netWorth.own.kind === "side" && <BalanceSide side={netWorth.own.side} fill="own" />}
            {netWorth.own.kind === "parts" && (
              <dl className="mt-5">
                {netWorth.own.parts.map((part) => (
                  <div key={part.label} className="flex justify-between py-1 font-ui text-[14px]">
                    <dt className="text-ui-muted">{part.label}</dt>
                    <dd className="text-ui-ink ui-amount">{part.amount}</dd>
                  </div>
                ))}
              </dl>
            )}
            {netWorth.owe !== null && <BalanceSide side={netWorth.owe} fill="owe" />}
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
            <p key={line} className={`mt-2 text-[15px] ${lineColour(line)}`}>
              {line}
            </p>
          ))}
        </section>
      )}

      {indicators.cushion.length > 0 && (
        <section className="mt-10">
          <h2 className="font-display text-[20px] text-ui-ink">{CUSHION_BLOCK_TITLE}</h2>
          {indicators.cushion.map((line) => (
            <p key={line} className={`mt-2 text-[15px] ${lineColour(line)}`}>
              {line}
            </p>
          ))}
        </section>
      )}
    </div>
  );
}
