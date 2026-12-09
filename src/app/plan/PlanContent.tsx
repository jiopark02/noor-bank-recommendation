"use client";

import Link from "next/link";
import { usePlanSummary } from "@/hooks/usePlanSummary";
import { PLAN_LOAD_FAILED, PLAN_NO_CONNECTION, PLAN_TRY_AGAIN } from "@/lib/planView";
import { BLOCK_NO_CONNECTION, DASHBOARD_CONNECT_LINK } from "@/app/dashboard/dashboardView";
import {
  ASSETS_TITLE,
  COMING_IN_TITLE,
  CUSHION_TITLE,
  DEBTS_TITLE,
  DEBT_PAYMENTS_TITLE,
  GOING_OUT_TITLE,
  LEFT_OVER_TITLE,
  NET_WORTH_TITLE,
  NEXT_CYCLE_NOT_READ,
  NEXT_CYCLE_TITLE,
  NEXT_STEP_TITLE,
  NOTHING_OWED,
  NOT_ADDED_UP,
  NOW_TITLE,
  SAVINGS_RATE_TITLE,
  planSheet,
  type Gauge,
  type NextCycle,
  type NowMine,
} from "./planSheet";
import { AmountLine, BalanceSide, Cell, CellLine, CellNote } from "./PlanCharts";

// The dashboard's status block: the surface background and no border.
const STATUS_FRAME = "rounded-ui-lg bg-ui-surface px-4 py-4";

function NowMineCells({ mine }: { mine: NowMine }) {
  return (
    <div className="mt-3 grid gap-3">
      <Cell heading={ASSETS_TITLE}>
        {mine.kind === "total" ? <BalanceSide side={mine.assets} fill="own" /> : <CellLine line={NOT_ADDED_UP} />}
      </Cell>
      <Cell heading={DEBTS_TITLE}>
        {mine.kind === "total" && mine.debts !== null && <BalanceSide side={mine.debts} fill="owe" />}
        {mine.kind === "total" && mine.debts === null && <CellLine line={NOTHING_OWED} />}
        {mine.kind === "lines" && <CellLine line={NOT_ADDED_UP} />}
      </Cell>
      <Cell heading={NET_WORTH_TITLE}>
        {mine.kind === "total" && (
          <p className="mt-2 font-display text-[24px] text-ui-ink ui-amount">{mine.netWorth.amount}</p>
        )}
        {mine.kind === "lines" && mine.lines.map((line, i) => <CellLine key={`${i}-${line}`} line={line} />)}
        {mine.notCounted.map((note, i) => (
          <CellNote key={`${i}-${note}`} note={note} />
        ))}
      </Cell>
    </div>
  );
}

function NextCycleCells({ cycle }: { cycle: NextCycle | null }) {
  const title = cycle === null ? NEXT_CYCLE_TITLE : cycle.title;
  return (
    <section aria-label={title}>
      <h2 className="font-display text-[20px] text-ui-ink">{title}</h2>
      <div className="mt-3 grid gap-3">
        {cycle === null && (
          <Cell heading={title}>
            <CellLine line={NEXT_CYCLE_NOT_READ} />
          </Cell>
        )}
        {cycle !== null && cycle.kind === "held" && (
          <Cell heading={title}>
            <CellLine line={cycle.line} />
          </Cell>
        )}
        {cycle !== null && cycle.kind === "figure" && (
          <>
            <Cell heading={COMING_IN_TITLE}>
              <CellLine line={cycle.comingIn} />
            </Cell>
            <Cell heading={GOING_OUT_TITLE}>
              {cycle.goingOut.kind === "line" && <CellLine line={cycle.goingOut.line} />}
              {cycle.goingOut.kind === "lines" && (
                <>
                  <ul className="mt-2">
                    {cycle.goingOut.lines.map((line) => (
                      <AmountLine key={line.label} line={line} />
                    ))}
                  </ul>
                  <ul className="mt-2 border-t border-ui-line pt-2">
                    <AmountLine line={cycle.goingOut.total} strong />
                  </ul>
                  <CellNote note={cycle.goingOut.note} />
                </>
              )}
            </Cell>
            <Cell heading={LEFT_OVER_TITLE}>
              {cycle.leftOver.kind === "line" && <CellLine line={cycle.leftOver.line} />}
              {cycle.leftOver.kind === "lines" && (
                <>
                  <ul className="mt-2">
                    {cycle.leftOver.lines.map((line) => (
                      <AmountLine key={line.label} line={line} />
                    ))}
                  </ul>
                  <ul className="mt-2 border-t border-ui-line pt-2">
                    <AmountLine line={cycle.leftOver.result} strong />
                  </ul>
                </>
              )}
            </Cell>
          </>
        )}
        {cycle !== null && (
          <Cell heading={NEXT_STEP_TITLE}>
            <CellLine line={cycle.next.line} />
            {cycle.next.link !== null && (
              <Link
                href={cycle.next.link.href}
                className="-mb-3 inline-flex min-h-[44px] items-center text-[15px] text-ui-ink underline underline-offset-2"
              >
                {cycle.next.link.label}
              </Link>
            )}
          </Cell>
        )}
      </div>
    </section>
  );
}

function GaugeCell({ gauge }: { gauge: Gauge }) {
  return (
    <Cell heading={gauge.title}>
      {gauge.kind === "figure" && (
        <>
          <p className="mt-2 font-display text-[24px] text-ui-ink ui-amount">{gauge.figure}</p>
          <CellNote note={gauge.caption} />
        </>
      )}
      {gauge.kind === "line" && <CellLine line={gauge.line} />}
    </Cell>
  );
}

/**
 * The plan screen's sheet. Mounted only after the page has confirmed the
 * session. Every sentence and amount comes from planSheet.ts; this file only
 * lays them out: "now" on the left, the stretch until the next cycle on the
 * right, the ratios in a row below. On a narrow window the columns stack.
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

  // No bank connected: a status block on the surface asks for a bank once and
  // links to Money; every cell keeps its frame and title and says, in one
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
        <div className="mt-8 grid gap-6 lg:grid-cols-2">
          {[NOW_TITLE, NEXT_CYCLE_TITLE].map((title) => (
            <Cell key={title} heading={title}>
              <CellLine line={BLOCK_NO_CONNECTION} />
            </Cell>
          ))}
        </div>
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          {[SAVINGS_RATE_TITLE, CUSHION_TITLE, DEBT_PAYMENTS_TITLE].map((title) => (
            <Cell key={title} heading={title}>
              <CellLine line={BLOCK_NO_CONNECTION} />
            </Cell>
          ))}
        </div>
      </div>
    );
  }

  if (state.kind === "failed") {
    return (
      <div className="mt-6 max-w-md">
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

  const sheet = planSheet(state, state.timeZone);

  return (
    <div className="font-ui">
      {sheet.asOf !== "" && <p className="mt-1 text-[13px] text-ui-muted">{sheet.asOf}</p>}

      {sheet.topNote !== null && (
        <p className="mt-6 rounded-ui-lg bg-ui-surface px-4 py-3 text-[14px] text-ui-ink">{sheet.topNote}</p>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-2">
        <section aria-label={NOW_TITLE}>
          <h2 className="font-display text-[20px] text-ui-ink">{NOW_TITLE}</h2>
          <NowMineCells mine={sheet.mine} />
        </section>
        <NextCycleCells cycle={sheet.nextCycle} />
      </div>

      <div className="mt-8 grid gap-3 sm:grid-cols-3">
        {sheet.gauges.map((gauge) => (
          <GaugeCell key={gauge.title} gauge={gauge} />
        ))}
      </div>
    </div>
  );
}
