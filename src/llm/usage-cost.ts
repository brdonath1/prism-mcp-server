/**
 * Shared cost-precedence helper for provider usage (telemetry honesty):
 *   1. provider-measured cost (xAI `cost_in_usd_ticks / 1e10`, includes tool
 *      fees such as X Search) wins, as does a provider-reported USD total
 *      (Perplexity `usage.cost.total_cost`);
 *   2. else a price-table estimate, but ONLY when both token counts were
 *      reported;
 *   3. else the cost is UNKNOWN. Missing counts are never substituted with 0,
 *      which would log a fabricated $0.
 */
export interface UsageCost {
  input_tokens: number;
  output_tokens: number;
  /** Provider-measured USD cost, or null. */
  cost_usd: number | null;
  /** True when neither a measured cost nor both token counts were reported. */
  cost_unknown: boolean;
}

export function resolveUsageCost(raw: {
  input: number | null | undefined;
  output: number | null | undefined;
  ticks?: number | null;
  usd?: number | null;
}): UsageCost {
  const fromTicks = typeof raw.ticks === "number" && Number.isFinite(raw.ticks) ? raw.ticks / 1e10 : null;
  const fromUsd = typeof raw.usd === "number" && Number.isFinite(raw.usd) && raw.usd >= 0 ? raw.usd : null;
  const cost_usd = fromUsd ?? fromTicks;
  const hasBoth = typeof raw.input === "number" && typeof raw.output === "number";
  return {
    input_tokens: raw.input ?? 0,
    output_tokens: raw.output ?? 0,
    cost_usd,
    cost_unknown: cost_usd === null && !hasBoth,
  };
}
