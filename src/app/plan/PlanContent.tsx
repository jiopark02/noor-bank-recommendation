"use client";

import { useState } from "react";
import Link from "next/link";
import { usePlanSummary } from "@/hooks/usePlanSummary";
import { usePlanSharedAccounts } from "@/hooks/usePlanSharedAccounts";
import { PLAN_LOAD_FAILED, PLAN_NO_CONNECTION, PLAN_TRY_AGAIN } from "@/lib/planView";
import { BLOCK_NO_CONNECTION, DASHBOARD_CONNECT_LINK } from "@/app/dashboard/dashboardView";
import {
  ASSETS_TITLE,
  COMING_IN_TITLE,
  DEBTS_TITLE,
  GOING_OUT_TITLE,
  LEFT_OVER_TITLE,
  NET_WORTH_TITLE,
  NEXT_STEP_TITLE,
  NOTHING_OWED,
  NOT_ADDED_UP,
  NOW_TITLE,
  OWN_DATA_ONLY,
  nowWithShared,
  planSheet,
  planSheetNoBank,
  scopeChoice,
  type Gauge,
  type NextCycle,
  type NextStep,
  type NowMine,
  type NowWithShared,
  type PlanScope,
  type ScopeChoice,
  type WorthColumn,
} from "./planSheet";
import { AmountLine, BalanceSide, Cell, CellLine, CellNote, PartList, TotalRow } from "./PlanCharts";

// The dashboard's status block: the surface background and no border.
const STATUS_FRAME = "rounded-ui-lg bg-ui-surface px-4 py-4";

function ScopeButtons({
  choice,
  scope,
  onChoose,
  onRetry,
}: {
  choice: ScopeChoice;
  scope: PlanScope;
  onChoose: (next: PlanScope) => void;
  onRetry: () => void;
}) {
  if (choice.kind === "none") return null;
  // While the new read runs the choice is "none", so the button is gone and
  // cannot be pressed again until that read answers.
  if (choice.kind === "failed") {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-x-3">
        <p className="text-[14px] text-ui-muted">{choice.line}</p>
        <button
          type="button"
          onClick={onRetry}
          className="min-h-[44px] text-[14px] text-ui-ink underline underline-offset-2"
        >
          {PLAN_TRY_AGAIN}
        </button>
      </div>
    );
  }
  return (
    <div role="group" aria-label={choice.label} className="mt-4 inline-flex rounded-ui-lg border border-ui-line p-1">
      {choice.options.map((option) => (
        <button
          key={option.scope}
          type="button"
          aria-pressed={scope === option.scope}
          onClick={() => onChoose(option.scope)}
          className={`min-h-[44px] rounded-ui-lg px-4 text-[14px] ${
            scope === option.scope ? "bg-ui-ink text-white" : "text-ui-ink"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function NowMineCells({ mine }: { mine: NowMine }) {
  return (
    <div className="mt-3 grid gap-3">
      <Cell heading={ASSETS_TITLE}>
        {mine.kind === "total" && <BalanceSide side={mine.assets} fill="own" />}
        {mine.kind === "lines" && <CellLine line={NOT_ADDED_UP} />}
        {mine.kind === "blank" && <CellLine line={mine.line} />}
      </Cell>
      <Cell heading={DEBTS_TITLE}>
        {mine.kind === "total" && mine.debts !== null && <BalanceSide side={mine.debts} fill="owe" />}
        {mine.kind === "total" && mine.debts === null && <CellLine line={NOTHING_OWED} />}
        {mine.kind === "lines" && <CellLine line={NOT_ADDED_UP} />}
        {mine.kind === "blank" && <CellLine line={mine.line} />}
      </Cell>
      <Cell heading={NET_WORTH_TITLE}>
        {mine.kind === "total" && (
          <p className="mt-2 font-display text-[24px] text-ui-ink ui-amount">{mine.netWorth.amount}</p>
        )}
        {mine.kind === "lines" && mine.lines.map((line, i) => <CellLine key={`${i}-${line}`} line={line} />)}
        {mine.kind === "blank" && <CellLine line={mine.line} />}
        {mine.notCounted.map((note, i) => (
          <CellNote key={`${i}-${note}`} note={note} />
        ))}
      </Cell>
    </div>
  );
}

function ColumnCell({ column }: { column: WorthColumn }) {
  return (
    <Cell heading={column.title}>
      {column.kind === "figures" && (
        <>
          <div className="mt-2">
            <TotalRow row={column.owned} />
            <PartList parts={column.ownedParts} />
          </div>
          <div className="mt-2 border-t border-ui-line pt-2">
            <TotalRow row={column.owed} />
            <PartList parts={column.owedParts} />
          </div>
          <div className="mt-2 border-t border-ui-line pt-2">
            <TotalRow row={column.net} />
          </div>
        </>
      )}
      {column.kind === "lines" && column.lines.map((line, i) => <CellLine key={`${i}-${line}`} line={line} />)}
      {column.notes.map((note, i) => (
        <CellNote key={`${i}-${note}`} note={note} />
      ))}
    </Cell>
  );
}

function NowSharedCells({ view }: { view: NowWithShared }) {
  return (
    <>
      <div className="mt-3 grid gap-3 xl:grid-cols-3">
        {view.columns.map((column) => (
          <ColumnCell key={column.title} column={column} />
        ))}
      </div>
      <p className="mt-3 text-[13px] text-ui-muted">{view.note}</p>
    </>
  );
}

/**
 * The right column. Its title is drawn once, as the column's heading; the
 * four cells below each carry their own title and are drawn in every state.
 */
function NextCycleCells({ cycle, step, ownOnly }: { cycle: NextCycle; step: NextStep; ownOnly: boolean }) {
  return (
    <section aria-label={cycle.title}>
      <h2 className="font-display text-[20px] text-ui-ink">{cycle.title}</h2>
      {ownOnly && <p className="mt-1 text-[13px] text-ui-muted">{OWN_DATA_ONLY}</p>}
      <div className="mt-3 grid gap-3">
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
        <NextStepCell step={step} />
      </div>
    </section>
  );
}

/** The dashboard's links for the same answer, or the sentence when it draws none. */
function NextStepCell({ step }: { step: NextStep }) {
  return (
    <Cell heading={NEXT_STEP_TITLE}>
      {step.kind === "none" && <CellLine line={step.line} />}
      {step.kind === "links" && (
        <ul className="mt-1">
          {step.links.map((link) => (
            <li key={link.label}>
              <Link
                href={link.href}
                className="inline-flex min-h-[44px] items-center text-[15px] text-ui-ink underline underline-offset-2"
              >
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Cell>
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
 * The sheet's two columns and its bottom row. The column titles are drawn
 * once each, as headings; every cell under them is drawn whatever the state.
 */
function SheetBody({
  mine,
  withShared = null,
  cycle,
  step,
  ownOnly = false,
  gauges,
}: {
  mine: NowMine;
  withShared?: NowWithShared | null;
  cycle: NextCycle;
  step: NextStep;
  ownOnly?: boolean;
  gauges: Gauge[];
}) {
  return (
    <>
      <div className="mt-8 grid gap-8 lg:grid-cols-2">
        <section aria-label={NOW_TITLE}>
          <h2 className="font-display text-[20px] text-ui-ink">{NOW_TITLE}</h2>
          {withShared === null ? <NowMineCells mine={mine} /> : <NowSharedCells view={withShared} />}
        </section>
        <NextCycleCells cycle={cycle} step={step} ownOnly={ownOnly} />
      </div>

      <div className="mt-8 grid gap-3 sm:grid-cols-3">
        {gauges.map((gauge) => (
          <GaugeCell key={gauge.title} gauge={gauge} />
        ))}
      </div>
    </>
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
  // The shared accounts are read only while the summary answer is loaded.
  const { shared, retry: retryShared } = usePlanSharedAccounts(state.kind === "loaded");
  const [scope, setScope] = useState<PlanScope>("mine");

  if (state.kind === "loading") {
    return (
      <div className="flex justify-center py-12" role="status" aria-label="Loading">
        <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" />
      </div>
    );
  }

  // No bank connected: a status block on the surface asks for a bank once and
  // links to Money; every cell of the sheet keeps its frame and title and
  // says, in one sentence, that it shows up once a bank is connected.
  if (state.kind === "none") {
    const blank = planSheetNoBank(BLOCK_NO_CONNECTION);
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
        <SheetBody mine={blank.mine} cycle={blank.nextCycle} step={blank.nextStep} gauges={blank.gauges} />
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

  const sheet = planSheet(state, state.timeZone, new Date());
  const choice = scopeChoice(shared);
  // The second scope is drawn only while the choice offers it.
  const withShared =
    scope === "with_shared" && choice.kind === "choice" && shared.kind === "loaded" && shared.owners !== null
      ? nowWithShared(state, shared.owners)
      : null;

  return (
    <div className="font-ui">
      {sheet.asOf !== "" && <p className="mt-1 text-[13px] text-ui-muted">{sheet.asOf}</p>}

      {sheet.topNote !== null && (
        <p className="mt-6 rounded-ui-lg bg-ui-surface px-4 py-3 text-[14px] text-ui-ink">{sheet.topNote}</p>
      )}

      <ScopeButtons
        choice={choice}
        scope={withShared === null ? "mine" : scope}
        onChoose={setScope}
        onRetry={retryShared}
      />

      <SheetBody
        mine={sheet.mine}
        withShared={withShared}
        cycle={sheet.nextCycle}
        step={sheet.nextStep}
        ownOnly={withShared !== null}
        gauges={sheet.gauges}
      />
    </div>
  );
}
