"use client";

import type { AccountsTabValue, TabView } from "./moneyView";
import { TabState } from "./TabState";

/**
 * The accounts tab: what the user owns and owes in one sentence, then the
 * accounts in four groups. Every string comes from accountsTab; this file
 * only lays them out.
 */
export default function AccountsTab({ tab }: { tab: TabView<AccountsTabValue> }) {
  if (tab.kind !== "ready") return <TabState tab={tab} />;
  const { netWorth, groups } = tab.value;

  return (
    <div className="font-ui">
      <section className="mt-6">
        {netWorth.kind === "total" && (
          <p className="font-display text-[24px] leading-snug text-ui-ink">{netWorth.sentence}</p>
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

      {groups.map((group) => (
        <section key={group.key} className="mt-8">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-display text-[20px] text-ui-ink">{group.title}</h2>
            {group.total !== null && (
              <p className="text-[15px] text-ui-ink tabular-nums">{group.total}</p>
            )}
          </div>
          <ul className="mt-3 rounded-ui-lg border border-ui-line">
            {group.rows.map((row) => (
              <li
                key={row.id}
                className="flex items-start justify-between gap-3 px-4 py-3 border-b border-ui-line last:border-b-0"
              >
                <div className="min-w-0">
                  <p className="text-[15px] text-ui-ink truncate">{row.name}</p>
                  {row.detail !== null && (
                    <p className="text-[13px] text-ui-muted truncate">{row.detail}</p>
                  )}
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="text-[15px] text-ui-ink tabular-nums">{row.amount}</p>
                  {row.note !== null && (
                    <p className="text-[13px] text-ui-muted tabular-nums">{row.note}</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
