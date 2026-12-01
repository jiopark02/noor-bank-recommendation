"use client";

import type { CashFlowTabValue, TabView } from "./moneyView";
import { TabState } from "./TabState";

/**
 * The cash flow tab: the monthly averages in sentences, from the summary's
 * insights. Every sentence comes from cashFlowTab; this file only lays them
 * out.
 */
export default function CashFlowTab({ tab }: { tab: TabView<CashFlowTabValue> }) {
  if (tab.kind !== "ready") return <TabState tab={tab} />;
  return (
    <section className="mt-6 font-ui">
      {tab.value.lines.map((line, i) => (
        <p key={`${i}-${line}`} className="mt-3 text-[15px] text-ui-ink tabular-nums">
          {line}
        </p>
      ))}
    </section>
  );
}
