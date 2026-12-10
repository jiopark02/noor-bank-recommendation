"use client";

import Link from "next/link";
import { useDepositAccounts } from "@/hooks/useDepositAccounts";
import {
  depositAccountsView,
  type DepositGroupView,
  type DepositProductView,
} from "@/lib/depositAccountsView";

// The plan screen's status block: the surface background and no border.
const STATUS_FRAME = "rounded-ui-lg bg-ui-surface px-4 py-4";
const LINK_CLASS = "inline-flex min-h-[44px] items-center text-[15px] text-ui-ink underline underline-offset-2";

function ProductCard({ product }: { product: DepositProductView }) {
  return (
    <li className="rounded-ui-lg border border-ui-line px-4 py-4">
      <h3 className="font-ui text-[16px] text-ui-ink">{product.name}</h3>
      {product.institution !== null && <p className="mt-1 text-[13px] text-ui-muted">{product.institution}</p>}
      <dl className="mt-3">
        {product.rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-3 py-1 text-[14px]">
            <dt className="text-ui-muted">{row.label}</dt>
            <dd className={row.figure ? "shrink-0 text-ui-ink ui-amount" : "shrink-0 text-ui-ink"}>{row.value}</dd>
          </div>
        ))}
      </dl>
      {product.caution !== null && <p className="mt-2 text-[13px] text-ui-muted">{product.caution}</p>}
    </li>
  );
}

function GroupSection({ group }: { group: DepositGroupView }) {
  return (
    <section aria-label={group.title} className="mt-8">
      <h2 className="font-display text-[20px] text-ui-ink">{group.title}</h2>
      <p className="mt-1 text-[14px] text-ui-ink">{group.basis}</p>
      {group.empty !== null ? (
        <p className="mt-3 text-[15px] text-ui-ink">{group.empty}</p>
      ) : (
        <>
          {group.products.length > 0 && (
            <>
              {group.order !== null && <p className="mt-1 text-[13px] text-ui-muted">{group.order}</p>}
              {group.rateNote !== null && <p className="mt-1 text-[14px] text-ui-ink">{group.rateNote}</p>}
              <ul className="mt-3 grid gap-3">
                {group.products.map((product) => (
                  <ProductCard key={product.key} product={product} />
                ))}
              </ul>
            </>
          )}
          {group.unknownRate !== null && (
            <>
              <h3 className="mt-6 font-ui text-[16px] text-ui-ink">{group.unknownRate.title}</h3>
              <p className="mt-1 text-[14px] text-ui-ink">{group.unknownRate.line}</p>
              <ul className="mt-3 grid gap-3">
                {group.unknownRate.products.map((product) => (
                  <ProductCard key={product.key} product={product} />
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The deposit account comparison. Mounted only after the page has confirmed
 * the session. Every sentence and figure comes from depositAccountsView.ts;
 * this file only lays them out, in the order they come.
 */
export default function DepositAccountsContent() {
  const { load, retry } = useDepositAccounts();
  const screen = depositAccountsView(load);

  if (screen.kind === "loading") {
    return (
      <div className="mt-6 flex items-center gap-3 font-ui" role="status">
        <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" aria-hidden="true" />
        <p className="text-[15px] text-ui-ink">{screen.line}</p>
      </div>
    );
  }

  if (screen.kind === "notice") {
    return (
      <div className={`mt-6 font-ui ${STATUS_FRAME}`}>
        <p className="text-[15px] text-ui-ink">{screen.line}</p>
        {screen.link !== null && (
          <Link href={screen.link.href} className={`mt-1 -mb-3 ${LINK_CLASS}`}>
            {screen.link.label}
          </Link>
        )}
      </div>
    );
  }

  // Reloads rather than reading again, as the page's delay screen does.
  if (screen.kind === "unconfirmed") {
    return (
      <div className="mt-6 max-w-md font-ui">
        <p className="text-[15px] text-ui-ink">{screen.line}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 w-full min-h-[44px] rounded-ui-lg bg-ui-ink text-white text-[15px]"
        >
          {screen.retry}
        </button>
      </div>
    );
  }

  if (screen.kind === "failed") {
    return (
      <div className="mt-6 max-w-md font-ui">
        <p className="text-[15px] text-ui-ink">{screen.line}</p>
        <button
          type="button"
          onClick={retry}
          className="mt-4 w-full min-h-[44px] rounded-ui-lg bg-ui-ink text-white text-[15px]"
        >
          {screen.retry}
        </button>
      </div>
    );
  }

  return (
    <div className="font-ui">
      <p className="mt-4 text-[15px] text-ui-ink">{screen.intro}</p>
      <p className="mt-3 text-[14px] text-ui-muted">{screen.requirements}</p>
      {screen.assumptionsNote !== null && (
        <p className="mt-3 rounded-ui-lg bg-ui-surface px-4 py-3 text-[14px] text-ui-ink">{screen.assumptionsNote}</p>
      )}
      {screen.groups.map((group) => (
        <GroupSection key={group.key} group={group} />
      ))}
    </div>
  );
}
