/**
 * Logging-only accounting of OpenAI usage, to estimate what a batch costs.
 *
 * Pure on purpose (no "server-only", no I/O): `openai()` feeds the shared `usageTracker` from
 * every call, and scripts print `formatUsageReport` at the end. Nothing here changes a request
 * or a response, and nothing is stored.
 */

/** Tokens of one call, normalised from both the Chat Completions and the Responses API. */
export interface CallUsage {
  input: number;
  /** Part of `input` served from the prompt cache (cheaper rate). */
  cached: number;
  /** Part of `input` written to the prompt cache (30m write rate), when the API reports it. */
  cacheWrite: number;
  output: number;
}

/**
 * ESTIMATED prices in USD per 1M tokens, copied from the OpenAI pricing page (Standard tier) on
 * 2026-12-15. Edit here when prices change; they are not read from the API. `cacheWrite` is the
 * 30-minute cache write rate. A model with no entry is counted in tokens but costs "?".
 */
export const PRICES_PER_MILLION: Record<string, { input: number; cachedInput: number; cacheWrite: number; output: number }> = {
  "gpt-6.3-astra": { input: 8, cachedInput: 0.4, cacheWrite: 10, output: 40 },
  "gpt-6.2-astra": { input: 8, cachedInput: 0.4, cacheWrite: 10, output: 40 },
  "gpt-6-astra": { input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50 },
  "gpt-6.2-sol": { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6.1-sol": { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6-sol": { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 },
  "gpt-6.1-terra": { input: 1, cachedInput: 0.05, cacheWrite: 1.25, output: 5 },
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
  "gpt-5.6-sol": { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 30 },
  "gpt-5.6-terra": { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 12 },
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 1.2 },
  // Embeddings bill input only (public list price, verify before relying on it).
  "text-embedding-3-small": { input: 0.02, cachedInput: 0.02, cacheWrite: 0.02, output: 0 },
};

/** Longest known model id the (possibly dated) model name starts with, e.g. "gpt-6-luna-2026-…". */
function priceFor(model: string) {
  const key = Object.keys(PRICES_PER_MILLION)
    .filter((id) => model === id || model.startsWith(`${id}-`))
    .sort((a, b) => b.length - a.length)[0];
  return key ? PRICES_PER_MILLION[key] : null;
}

export interface ModelUsage extends CallUsage {
  model: string;
  calls: number;
}

/** Estimated USD for a usage row, or null when the model has no price entry. */
export function estimateCost(row: CallUsage & { model: string }): number | null {
  const price = priceFor(row.model);
  if (!price) return null;
  const fresh = Math.max(0, row.input - row.cached - row.cacheWrite);
  return (fresh * price.input + row.cached * price.cachedInput + row.cacheWrite * price.cacheWrite + row.output * price.output) / 1e6;
}

/** Reads `usage` from a Chat Completions or Responses API result; null when absent (e.g. streams). */
export function readUsage(response: unknown): CallUsage | null {
  const usage = (response as { usage?: Record<string, unknown> } | null | undefined)?.usage;
  if (!usage || typeof usage !== "object") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const details = (usage.prompt_tokens_details ?? usage.input_tokens_details ?? {}) as Record<string, unknown>;
  return {
    input: num(usage.prompt_tokens ?? usage.input_tokens),
    cached: num(details.cached_tokens),
    cacheWrite: num(details.cache_write_tokens ?? details.cache_creation_tokens),
    output: num(usage.completion_tokens ?? usage.output_tokens),
  };
}

export class UsageTracker {
  private rows = new Map<string, ModelUsage>();

  record(model: string, usage: CallUsage) {
    const row = this.rows.get(model) ?? { model, calls: 0, input: 0, cached: 0, cacheWrite: 0, output: 0 };
    row.calls += 1;
    row.input += usage.input;
    row.cached += usage.cached;
    row.cacheWrite += usage.cacheWrite;
    row.output += usage.output;
    this.rows.set(model, row);
  }

  /** Copy of the per-model totals, sorted by model name. */
  snapshot(): ModelUsage[] {
    return [...this.rows.values()].map((r) => ({ ...r })).sort((a, b) => a.model.localeCompare(b.model));
  }

  reset() {
    this.rows.clear();
  }
}

/** Shared by `openai()`: every call of the process lands here. */
export const usageTracker = new UsageTracker();

/** What was used between two snapshots (e.g. around one request). */
export function diffUsage(after: ModelUsage[], before: ModelUsage[]): ModelUsage[] {
  const prev = new Map(before.map((r) => [r.model, r]));
  return after
    .map((r) => {
      const p = prev.get(r.model);
      return p
        ? { ...r, calls: r.calls - p.calls, input: r.input - p.input, cached: r.cached - p.cached, cacheWrite: r.cacheWrite - p.cacheWrite, output: r.output - p.output }
        : r;
    })
    .filter((r) => r.calls > 0);
}

const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;
const int = (n: number) => n.toLocaleString("en-US");

/** Per-model table with estimated cost, total and cost per garment. Prices are ESTIMATES. */
export function formatUsageReport(rows: ModelUsage[], garments: number): string {
  if (!rows.length) return "Uso de OpenAI: sin llamadas.";
  const lines = rows.map((r) => {
    const cost = estimateCost(r);
    return [r.model, String(r.calls), int(r.input), int(r.cached), int(r.cacheWrite), int(r.output), cost === null ? "?" : usd(cost)];
  });
  const header = ["modelo", "llamadas", "entrada", "en caché", "escr. caché", "salida", "costo est."];
  const table = [header, ...lines];
  const widths = header.map((_, i) => Math.max(...table.map((row) => row[i].length)));
  const render = (row: string[]) => row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join("  ");

  const priced = rows.map(estimateCost);
  const total = priced.reduce<number>((sum, c) => sum + (c ?? 0), 0);
  const unpriced = rows.filter((_, i) => priced[i] === null).map((r) => r.model);
  return [
    "Uso de OpenAI (costos ESTIMADOS con la tabla PRICES_PER_MILLION de src/lib/openaiUsage.ts, sin descuentos ni caché no reportada):",
    render(header),
    ...lines.map(render),
    `Total estimado: ${usd(total)}${garments > 0 ? ` | por prenda (${garments}): ${usd(total / garments)}` : ""}`,
    ...(unpriced.length ? [`Sin precio en la tabla (no suman al total): ${unpriced.join(", ")}`] : []),
  ].join("\n");
}
