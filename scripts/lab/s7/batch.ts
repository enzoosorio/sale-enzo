// S7 · Gemini Batch API (generateContent) with nano-banana-2.1. Usage: batch.ts submit | poll
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "dotenv";
import sharp from "sharp";
import { PROTECTED_IRON_PROMPT } from "../../../src/lib/retouch/gemini";
import { prepareIronInput } from "../../../src/lib/retouch/protectedIron";

const root = process.env.S7_ROOT!;
const out = join(process.cwd(), "ingest", "iron-lab", "s7");
const cached = join(root, "ingest", "iron-lab", "real", "tanda-02");
const MODEL = "gemini-nano-banana-2.1";
const API = "https://generativelanguage.googleapis.com/v1beta";
const batchDir = join(out, "batch");
export const photos = [
  { id: "IMG-1635", file: "7bf8e213c2fc947deeedda6c671e28f02a7b1d456b7d099724457ecd1200a750" },
  { id: "IMG-1655", file: "1630dec5e718cb41821c9b296ec64a76f7511c41b8e1b26dc2d7aaebebb64af3" },
  { id: "IMG-1623", file: "ffb3c11dc00cec2c4091ea996e3b5bf94f5a25b6c7c6be104fb6992ec8f381c9" },
  { id: "IMG-1579", file: "2bc0fd0487a4be161b0615bd2e421022d3f449028a7bd8cef8c8bb2fef5ea024" },
  { id: "IMG-1639", file: "70c46dd3d7c0321c6eae68b4a336ee8a5c9909992d06bb0d4d1a4e4862d7f112" },
  { id: "IMG-1600", file: "97e86bf87f7bebb0fd7f7c6ae6d251d2fcc3a6b02898fc332f5e80efa0c32da7" },
  { id: "IMG-1675", file: "04e52f2c3d92a08c85ecfa1717ed4a7e46f4886b3196aefa2397f84bbfd93e10" },
];

async function key() {
  const k = parse(await readFile(join(root, ".env"))).GEMINI_API_KEY;
  if (!k) throw new Error("Falta GEMINI_API_KEY");
  return k;
}

async function submit() {
  await mkdir(batchDir, { recursive: true });
  const requests = [];
  for (const p of photos) {
    const input = await prepareIronInput(await readFile(join(cached, p.file + ".cutout.webp")));
    await writeFile(join(batchDir, p.id + ".input.jpg"), input.bytes);
    requests.push({
      request: {
        contents: [{ parts: [
          { text: PROTECTED_IRON_PROMPT },
          { inlineData: { mimeType: "image/jpeg", data: Buffer.from(input.bytes).toString("base64") } },
        ] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "1:1", imageSize: "1K" } },
      },
      metadata: { key: p.id },
    });
  }
  const t0 = Date.now();
  const res = await fetch(`${API}/models/${MODEL}:batchGenerateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": await key(), "Content-Type": "application/json" },
    body: JSON.stringify({ batch: { display_name: "s7-iron-" + Date.now(), input_config: { requests: { requests } } } }),
  });
  const text = await res.text();
  console.log(res.status, text.slice(0, 600));
  if (!res.ok) throw new Error("submit failed");
  const json = JSON.parse(text);
  await writeFile(join(batchDir, "submitted.json"), JSON.stringify({ name: json.name, submittedAt: t0, raw: json }, null, 2));
}

async function poll() {
  const meta = JSON.parse(await readFile(join(batchDir, "submitted.json"), "utf8"));
  const res = await fetch(`${API}/${meta.name}`, { headers: { "x-goog-api-key": await key() } });
  const json = await res.json();
  const state = json.metadata?.state ?? json.state;
  console.log("state:", state, "elapsed s:", Math.round((Date.now() - meta.submittedAt) / 1000));
  if (state !== "BATCH_STATE_SUCCEEDED" && state !== "JOB_STATE_SUCCEEDED") {
    if (/FAILED|CANCELLED|EXPIRED/.test(String(state))) console.log(JSON.stringify(json).slice(0, 800));
    return;
  }
  await writeFile(join(batchDir, "response.raw.json"), JSON.stringify(json));
  const inlined = json.response?.inlinedResponses?.inlinedResponses ?? json.response?.inlinedResponses ?? json.dest?.inlinedResponses ?? [];
  const list = Array.isArray(inlined) ? inlined : inlined.inlinedResponses ?? [];
  const rows = [];
  for (const item of list) {
    const id = item.metadata?.key as string;
    const resp = item.response;
    const part = resp?.candidates?.[0]?.content?.parts?.find((x: any) => x.inlineData || x.inline_data);
    const data = part?.inlineData?.data ?? part?.inline_data?.data;
    if (!data) { rows.push({ id, status: "error", error: item.error ?? resp?.candidates?.[0]?.finishReason }); continue; }
    await sharp(Buffer.from(data, "base64")).jpeg({ quality: 97 }).toFile(join(batchDir, id + ".guide.jpg"));
    rows.push({ id, status: "ok", usage: resp.usageMetadata });
  }
  await writeFile(join(batchDir, "results.json"), JSON.stringify({ completedAt: Date.now(), submittedAt: meta.submittedAt, rows }, null, 2));
  console.log(JSON.stringify(rows.map(r => ({ id: r.id, status: r.status })), null, 0));
}

const mode = process.argv[2];
void (mode === "submit" ? submit() : poll()).catch((e) => { console.error(e.message); process.exitCode = 1; });
