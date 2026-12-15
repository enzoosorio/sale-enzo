/**
 * OpenAI model ids and the request params that depend on the model generation.
 *
 * Pure on purpose (no "server-only"): the catalog functions that use it also run
 * from tests and scripts. An env var may still pin an older model, so every
 * param below is chosen from the model actually being called.
 */

export const DEFAULT_TEXT_MODEL = "gpt-6-luna";
export const DEFAULT_TRANSCRIBE_MODEL = "gpt-transcribe";

export const chatModel = () => process.env.OPENAI_CHAT_MODEL || DEFAULT_TEXT_MODEL;
export const visionModel = () => process.env.OPENAI_VISION_MODEL || DEFAULT_TEXT_MODEL;
/** Model for the web_search title check; falls back to the chat model. */
/**
 * Model for the zoomed size pass. Defaults to the regular vision model (cheap). A stronger one
 * (measured: gpt-6.3-astra read 11/13 sizes vs 9/13 with the default, at a much higher cost)
 * is opt-in through OPENAI_SIZE_MODEL.
 */
export const sizeModel = () => process.env.OPENAI_SIZE_MODEL || visionModel();
export const webModel = () => process.env.OPENAI_WEB_MODEL || chatModel();
export const transcribeModel = () => process.env.OPENAI_TRANSCRIBE_MODEL || DEFAULT_TRANSCRIBE_MODEL;

export type Effort = "none" | "low";

/** GPT-5 and later, and the o-series: they take a reasoning effort instead of a temperature. */
export const isReasoningModel = (model: string) => /^(gpt-([5-9]|\d{2})|o\d)/.test(model);

/** Chat Completions: spread into the request. */
export function chatSampling(model: string, temperature: number, effort: Effort) {
  return isReasoningModel(model) ? { reasoning_effort: effort } : { temperature };
}

/** Responses API: spread into the request. Older models get nothing. */
export function responseReasoning(model: string, effort: Effort) {
  return isReasoningModel(model) ? { reasoning: { effort } } : {};
}

/** `gpt-transcribe` replaced the singular `language` field with a `languages` list. */
export function languageHint(model: string, language: string) {
  return model.startsWith("gpt-transcribe") ? { languages: [language] } : { language };
}
