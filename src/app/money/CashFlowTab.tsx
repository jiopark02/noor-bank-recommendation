"use client";

import { NOT_ENOUGH_HISTORY } from "@/lib/planView";
import { CASH_FLOW_NO_INCOME, type CashFlowTabValue, type TabView } from "./moneyView";
import { TabState } from "./TabState";

/** The sentences that say an average is not there yet, drawn muted. */
const NOT_THERE_YET = [NOT_ENOUGH_HISTORY, CASH_FLOW_NO_INCOME];

/**
 * The cash flow tab: the monthly averages in sentences, from the summary's
 * insights. Every sentence comes from cashFlowTab; this file only lays them
 * out. A sentence saying the average is not there yet is muted; the averages
 * and a sentence saying the data could not be used keep ink.
 */
export default function CashFlowTab({ tab }: { tab: TabView<CashFlowTabValue> }) {
  if (tab.kind !== "ready") return <TabState tab={tab} />;
  return (
    <section className="mt-6 font-ui">
      {tab.value.lines.map((line, i) => (
        <p
          key={`${i}-${line}`}
          className={`mt-3 text-[15px] ${NOT_THERE_YET.indexOf(line) !== -1 ? "text-ui-muted" : "text-ui-ink"}`}
        >
          {line}
        </p>
      ))}
    </section>
  );
}
