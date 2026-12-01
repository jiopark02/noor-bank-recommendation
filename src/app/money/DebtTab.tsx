"use client";

import { CREDIT_CARDS_LABEL, LOANS_LABEL } from "@/lib/planView";
import type { DebtRow, DebtTabValue, TabView } from "./moneyView";
import { TabState } from "./TabState";

function Rows({ rows }: { rows: DebtRow[] }) {
  return (
    <ul className="mt-3 rounded-ui-lg border border-ui-line">
      {rows.map((row) => (
        <li
          key={row.id}
          className="flex items-start justify-between gap-3 px-4 py-3 border-b border-ui-line last:border-b-0"
        >
          <div className="min-w-0">
            <p className="text-[15px] text-ui-ink truncate">{row.name}</p>
            {row.detail !== null && <p className="text-[13px] text-ui-muted truncate">{row.detail}</p>}
          </div>
          <div className="text-right flex-shrink-0">
            <p className="text-[15px] text-ui-ink tabular-nums">{row.amount}</p>
            {row.notes.map((note) => (
              <p key={note} className="text-[13px] text-ui-muted tabular-nums">
                {note}
              </p>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The debt tab: what the user owes in total, then cards, loans and any
 * overdrawn account. Every string comes from debtTab; this file only lays
 * them out.
 */
export default function DebtTab({ tab }: { tab: TabView<DebtTabValue> }) {
  if (tab.kind !== "ready") return <TabState tab={tab} />;
  const value = tab.value;

  return (
    <div className="font-ui">
      <section className="mt-6">
        {value.totalLines.map((line, i) => (
          <p
            key={`${i}-${line}`}
            className={i === 0 ? "font-display text-[24px] leading-snug text-ui-ink" : "mt-2 text-[15px] text-ui-ink"}
          >
            {line}
          </p>
        ))}
        {value.emptyLine !== null && <p className="mt-2 text-[15px] text-ui-ink">{value.emptyLine}</p>}
      </section>

      {value.cards.length > 0 && (
        <section className="mt-8">
          <h2 className="font-display text-[20px] text-ui-ink">{CREDIT_CARDS_LABEL}</h2>
          <Rows rows={value.cards} />
        </section>
      )}

      {value.loans.length > 0 && (
        <section className="mt-8">
          <h2 className="font-display text-[20px] text-ui-ink">{LOANS_LABEL}</h2>
          <Rows rows={value.loans} />
        </section>
      )}

      {value.overdrawn !== null && (
        <section className="mt-8">
          <h2 className="font-display text-[20px] text-ui-ink">{value.overdrawn.title}</h2>
          <Rows rows={value.overdrawn.rows} />
        </section>
      )}

      {value.ratesLine !== null && <p className="mt-8 text-[13px] text-ui-muted">{value.ratesLine}</p>}
    </div>
  );
}
