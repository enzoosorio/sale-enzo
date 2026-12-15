import "server-only";
import OpenAI from "openai";
import { readUsage, usageTracker } from "./openaiUsage";

let client: OpenAI | null = null;

export function openai(): OpenAI {
  if (!client) {
    client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    trackUsage(client);
  }
  return client;
}

/**
 * Logging only: wraps the create() methods so every call reports its token usage to
 * `usageTracker`. The request and the response pass through untouched; if reading usage ever
 * fails it is ignored.
 */
function trackUsage(target: OpenAI) {
  const wrap = (owner: Record<string, unknown>) => {
    const original = (owner.create as (...args: unknown[]) => Promise<unknown>).bind(owner);
    owner.create = async (body: { model?: string }, ...rest: unknown[]) => {
      const response = await original(body, ...rest);
      try {
        const usage = readUsage(response);
        if (usage) usageTracker.record(body?.model ?? (response as { model?: string }).model ?? "unknown", usage);
      } catch {
        /* accounting must never affect a request */
      }
      return response;
    };
  };
  wrap(target.chat.completions as unknown as Record<string, unknown>);
  wrap(target.responses as unknown as Record<string, unknown>);
  wrap(target.embeddings as unknown as Record<string, unknown>);
}

export { visionModel, webModel } from "./openaiModels";

/** Fixed domain vocabulary that speech-to-text tends to mangle. */
export const STT_VOCABULARY = [
  "Dri-FIT",
  "HeatGear",
  "ColdGear",
  "Gymshark",
  "The North Face",
  "Under Armour",
  "oversize",
  "boxy",
  "slim fit",
  "manga corta",
  "manga larga",
  "unisex",
];
