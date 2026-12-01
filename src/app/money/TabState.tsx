"use client";

import type { TabView } from "./moneyView";

/**
 * What a tab draws before its figures are ready: a loading mark, or the line
 * for no connected bank. A failed load draws nothing here; the screen's box
 * says so. Returns null for a ready tab, which draws its own content.
 */
export function TabState<T>({ tab }: { tab: TabView<T> }) {
  if (tab.kind === "loading") {
    return (
      <div className="flex justify-center py-12" role="status" aria-label="Loading">
        <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" />
      </div>
    );
  }
  if (tab.kind === "none") {
    return <p className="mt-6 font-ui text-[15px] text-ui-ink">{tab.line}</p>;
  }
  return null;
}
