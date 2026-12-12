import { describe, expect, it, vi } from "vitest";
import { chunk, RateLimitError, runIronQueue, type IronJobState } from "./ironQueue";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);

function collect() {
  const log: Record<string, (IronJobState | "done")[]> = {};
  const messages: Record<string, string | undefined> = {};
  return {
    log,
    messages,
    onState: (id: string, state: IronJobState | "done", message?: string) => {
      (log[id] ??= []).push(state);
      if (message) messages[id] = message;
    },
  };
}

describe("runIronQueue", () => {
  it("runs 5 photos in parallel and one simulated failure does not stop the other 4", async () => {
    const c = collect();
    let active = 0;
    let peak = 0;
    const run = vi.fn(async (id: string) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      if (id === "p3") throw new Error("Gemini no devolvió una imagen");
    });
    await runIronQueue(ids(5), { run, onState: c.onState });
    expect(peak).toBe(5);
    expect(run).toHaveBeenCalledTimes(5);
    const final = Object.fromEntries(Object.entries(c.log).map(([id, s]) => [id, s.at(-1)]));
    expect(final).toEqual({ p1: "done", p2: "done", p3: "failed", p4: "done", p5: "done" });
    expect(c.messages.p3).toMatch(/Gemini/);
  });

  it("sends tandas of 5 one after another", async () => {
    const c = collect();
    const started: string[] = [];
    const run = async (id: string) => {
      started.push(id);
      await new Promise((r) => setTimeout(r, 2));
    };
    await runIronQueue(ids(7), { run, onState: c.onState });
    expect(chunk(ids(7), 5).map((b) => b.length)).toEqual([5, 2]);
    expect(started.indexOf("p6")).toBeGreaterThan(started.indexOf("p5"));
    expect(Object.values(c.log).every((s) => s.at(-1) === "done")).toBe(true);
  });

  it("retries a Gemini rate limit and then succeeds", async () => {
    const c = collect();
    const sleep = vi.fn(async () => {});
    let calls = 0;
    const run = async () => {
      if (++calls < 3) throw new RateLimitError("limit");
    };
    await runIronQueue(["a"], { run, onState: c.onState, sleep });
    expect(calls).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(c.log.a.at(-1)).toBe("done");
    expect(c.log.a).toContain("waiting");
  });

  it("gives up after the retries and fails only that photo", async () => {
    const c = collect();
    const run = async (id: string) => {
      if (id === "a") throw new RateLimitError("limit");
    };
    await runIronQueue(["a", "b"], { run, onState: c.onState, sleep: async () => {}, retries: 2 });
    expect(c.log.a.at(-1)).toBe("failed");
    expect(c.log.b.at(-1)).toBe("done");
  });

  it("ignores duplicate ids", async () => {
    const run = vi.fn(async () => {});
    await runIronQueue(["a", "a"], { run, onState: () => {} });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
