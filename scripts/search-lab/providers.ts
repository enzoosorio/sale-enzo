import { z } from "zod";

/** List prices read on 2026-12-11. Free allowances are not subtracted. */
export const PRICES = {
  visionPerUnit: 3.5 / 1000, // Web Detection; first 1,000 units a month are free
  geminiInputPerToken: 0.75 / 1e6, // gemini-3.8-flash until 2026-12-31 (doubles on 2027-01-01)
  geminiOutputPerToken: 3.75 / 1e6,
  searchPerQuery: 14 / 1000, // first 5,000 search requests a month are free
};

const TIMEOUT_MS = 150_000;

async function post(url: string, key: string, body: object, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.replaceAll(key, "[clave]").slice(0, 600)}`);
  return JSON.parse(text);
}

const image = z.object({ url: z.string() });
const visionSchema = z.object({
  responses: z.array(z.object({
    error: z.object({ message: z.string() }).optional(),
    webDetection: z.object({
      bestGuessLabels: z.array(z.object({ label: z.string().optional() })).default([]),
      webEntities: z.array(z.object({ description: z.string().optional(), score: z.number().optional() })).default([]),
      fullMatchingImages: z.array(image).default([]),
      partialMatchingImages: z.array(image).default([]),
      visuallySimilarImages: z.array(image).default([]),
      pagesWithMatchingImages: z.array(z.object({
        url: z.string(),
        pageTitle: z.string().optional(),
        fullMatchingImages: z.array(image).optional(),
        partialMatchingImages: z.array(image).optional(),
      })).default([]),
    }).optional(),
  })).min(1),
});

export async function vision(jpeg: Buffer, key: string) {
  const raw = await post("https://vision.googleapis.com/v1/images:annotate", key, {
    requests: [{
      image: { content: jpeg.toString("base64") },
      features: [{ type: "WEB_DETECTION", maxResults: 20 }],
    }],
  });
  const [first] = visionSchema.parse(raw).responses;
  if (first.error) throw new Error(first.error.message.replaceAll(key, "[clave]"));
  const web = first.webDetection;
  return {
    raw,
    costUsd: PRICES.visionPerUnit,
    labels: web?.bestGuessLabels.flatMap((item) => item.label ?? []) ?? [],
    entities: web?.webEntities.flatMap((item) => item.description ? [{ name: item.description, score: item.score ?? 0 }] : []) ?? [],
    pages: web?.pagesWithMatchingImages.map((page) => ({
      url: page.url,
      title: (page.pageTitle ?? "").replace(/<[^>]+>/g, ""),
      image: (page.fullMatchingImages ?? page.partialMatchingImages)?.[0]?.url ?? null,
      full: Boolean(page.fullMatchingImages?.length),
    })) ?? [],
    similarImages: web?.visuallySimilarImages.map((item) => item.url) ?? [],
    fullImages: web?.fullMatchingImages.length ?? 0,
    partialImages: web?.partialMatchingImages.length ?? 0,
  };
}

const answerSchema = z.object({
  brand: z.string(),
  productName: z.string(),
  styleCode: z.string(),
  color: z.string(),
  match: z.enum(["exact", "similar", "none"]),
  confidence: z.number(),
  url: z.string(),
  otherUrls: z.array(z.string()),
  evidence: z.string(),
});
export type Answer = z.infer<typeof answerSchema>;

/**
 * The JSON shape is asked for in the prompt, and the call goes to the
 * Interactions API: generateContent with this model searched but returned no
 * grounding metadata, so searches could not be counted.
 */
export const GEMINI_PROMPT = [
  "This photo shows one second-hand garment on a green cloth.",
  "Use Google Search to find the product page (manufacturer, retailer or resale listing) of this exact item: same brand, same model, same print and same colorway.",
  "Set match to \"exact\" only if a search result describes this same model, print and colorway.",
  "Set it to \"similar\" if you only found the same product line or a look-alike, and to \"none\" if nothing useful turned up. Saying none is a good answer for generic or unbranded clothes.",
  "url is the best page you actually saw in the search results, or an empty string. Never build or guess a URL.",
  "styleCode is the manufacturer's code only if a source states it, otherwise an empty string.",
  "Leave unknown fields as empty strings. Write evidence in Spanish, one or two sentences.",
  "Reply with only this JSON object, no other text:",
  "{\"brand\":\"\",\"productName\":\"\",\"styleCode\":\"\",\"color\":\"\",\"match\":\"exact|similar|none\",\"confidence\":0.0,\"url\":\"\",\"otherUrls\":[],\"evidence\":\"\"}",
].join(" ");

const interactionSchema = z.object({
  steps: z.array(z.object({
    type: z.string(),
    arguments: z.object({ queries: z.array(z.string()).optional() }).optional(),
    result: z.unknown().optional(),
    content: z.array(z.object({
      type: z.string(),
      text: z.string().optional(),
      annotations: z.array(z.object({ type: z.string(), url: z.string().optional(), title: z.string().optional() })).optional(),
    })).optional(),
  })),
  usage: z.object({
    total_input_tokens: z.number().default(0),
    total_output_tokens: z.number().default(0),
    total_thought_tokens: z.number().default(0),
    total_tool_use_tokens: z.number().default(0),
    grounding_tool_count: z.array(z.object({ type: z.string(), count: z.number() })).default([]),
  }),
});
const suggestionSchema = z.array(z.object({ search_suggestions: z.string() }));

export async function gemini(jpeg: Buffer, key: string, model: string, maxSearches?: number) {
  const limit = maxSearches ? ` Run at most ${maxSearches} search queries in total.` : "";
  const raw = await post("https://generativelanguage.googleapis.com/v1beta/interactions", key, {
    model,
    store: false,
    input: [
      { type: "text", text: GEMINI_PROMPT + limit },
      { type: "image", mime_type: "image/jpeg", data: jpeg.toString("base64") },
    ],
    tools: [{ type: "google_search" }],
  }, { "Api-Revision": "2026-05-20" });
  const { steps, usage } = interactionSchema.parse(raw);
  const output = steps.filter((step) => step.type === "model_output").flatMap((step) => step.content ?? []);
  const body = output.map((part) => part.text ?? "").join("");
  const queries = steps.filter((step) => step.type === "google_search_call").flatMap((step) => step.arguments?.queries ?? []);
  const billedSearches = usage.grounding_tool_count.find((item) => item.type === "google_search")?.count ?? queries.length;
  const sources = new Map(output.flatMap((part) => part.annotations ?? [])
    .flatMap((note) => note.url ? [[note.url, { url: note.url, title: note.title ?? "" }] as const] : []));
  const suggestions = steps.filter((step) => step.type === "google_search_result")
    .flatMap((step) => suggestionSchema.safeParse(step.result).data ?? []);
  const tokensUsd = usage.total_input_tokens * PRICES.geminiInputPerToken
    + (usage.total_output_tokens + usage.total_thought_tokens) * PRICES.geminiOutputPerToken;
  return {
    raw,
    answer: answerSchema.parse(JSON.parse(body.slice(body.indexOf("{"), body.lastIndexOf("}") + 1))),
    queries,
    billedSearches,
    sources: [...sources.values()],
    searchSuggestions: suggestions.at(-1)?.search_suggestions ?? "",
    usage,
    tokensUsd,
    costUsd: tokensUsd + billedSearches * PRICES.searchPerQuery,
  };
}

export type VisionResult = Awaited<ReturnType<typeof vision>>;
export type GeminiResult = Awaited<ReturnType<typeof gemini>>;

/** Does the page behind a returned link exist? Gemini can write URLs it never saw. */
export async function checkLink(url: string) {
  try {
    if (!/^https?:\/\//i.test(url)) return { url, status: 0, finalUrl: url, title: "" };
    const response = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; search-lab)", "Accept-Language": "en-US,en" },
      signal: AbortSignal.timeout(15_000),
    });
    const html = (await response.text()).slice(0, 200_000);
    const title = /<title[^>]*>([^<]*)/i.exec(html)?.[1]?.trim() ?? "";
    return { url, status: response.status, finalUrl: response.url, title };
  } catch {
    return { url, status: 0, finalUrl: url, title: "" };
  }
}
export type Link = Awaited<ReturnType<typeof checkLink>>;
