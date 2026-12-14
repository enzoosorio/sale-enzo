/**
 * Client-side scheduling for ironing several photos at once.
 * Photos go out in batches of BATCH_SIZE; inside a batch they run in parallel (up to
 * `concurrency`), so one slow or failed photo never holds back the others. A Gemini
 * rate limit (HTTP 429) is retried with a growing wait; any other failure is final
 * for that photo only. The next batch starts when the current one has settled.
 */

export const BATCH_SIZE = 5;
export const IRON_CONCURRENCY = 5;
export const MAX_RATE_LIMIT_RETRIES = 3;

export type IronJobState = "queued" | "running" | "waiting" | "failed";

/** The route sends 429 only when Gemini rejected the call before generating anything. */
export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export interface IronQueueOptions {
  /** Performs one ironing; throws RateLimitError to be retried, any other error to fail that photo. */
  run: (id: string) => Promise<void>;
  onState: (id: string, state: IronJobState | "done", message?: string) => void;
  concurrency?: number;
  batchSize?: number;
  retries?: number;
  /** Injected so tests don't wait. */
  sleep?: (ms: number) => Promise<void>;
  backoffMs?: (attempt: number) => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const defaultBackoff = (attempt: number) => 4000 * 2 ** attempt;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function runOne(id: string, o: Required<Pick<IronQueueOptions, "retries" | "sleep" | "backoffMs">> & IronQueueOptions) {
  for (let attempt = 0; ; attempt++) {
    o.onState(id, "running");
    try {
      await o.run(id);
      o.onState(id, "done");
      return;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof RateLimitError && attempt < o.retries) {
        o.onState(id, "waiting", "Gemini pidió esperar; se reintenta solo.");
        await o.sleep(o.backoffMs(attempt));
        continue;
      }
      o.onState(id, "failed", message);
      return;
    }
  }
}

/** Resolves when every photo has settled; never rejects. */
export async function runIronQueue(ids: readonly string[], options: IronQueueOptions): Promise<void> {
  const o = { retries: MAX_RATE_LIMIT_RETRIES, sleep: realSleep, backoffMs: defaultBackoff, ...options };
  const concurrency = Math.max(1, o.concurrency ?? IRON_CONCURRENCY);
  const unique = [...new Set(ids)];
  for (const id of unique) o.onState(id, "queued");
  for (const batch of chunk(unique, o.batchSize ?? BATCH_SIZE)) {
    let next = 0;
    const worker = async () => {
      while (next < batch.length) await runOne(batch[next++], o);
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, worker));
  }
}
