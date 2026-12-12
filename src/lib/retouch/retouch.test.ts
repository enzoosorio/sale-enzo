import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { findImagePayload, geminiProvider, IRON_PROMPT, PROTECTED_IRON_PROMPT } from "./gemini";
import { photoroomProvider } from "./photoroom";
import { RetouchError } from "./types";

const photo = async (width: number, height: number) => ({
  bytes: new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#888888" } }).jpeg().toBuffer()),
  mime: "image/jpeg",
});
const input = await photo(64, 64);
const b64 = Buffer.from("x".repeat(300)).toString("base64");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("findImagePayload", () => {
  it("finds the image wherever the response nests it", () => {
    expect(findImagePayload({ output_image: { type: "image", data: b64, mime_type: "image/png" } })).toEqual({ data: b64, mime: "image/png" });
    expect(findImagePayload({ steps: [{ type: "model_output", content: [{ type: "text", text: "hi" }, { type: "image", data: b64 }] }] })).toEqual({
      data: b64,
      mime: "image/jpeg",
    });
  });

  it("ignores short strings and non-images", () => {
    expect(findImagePayload({ steps: [{ content: [{ type: "text", data: b64 }] }] })).toBeNull();
    expect(findImagePayload({ output_image: { type: "image", data: "abc" } })).toBeNull();
    expect(findImagePayload(null)).toBeNull();
  });
});

describe("geminiProvider", () => {
  it("sends the guarded prompt plus the image and returns the edited bytes", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ steps: [{ content: [{ type: "image", data: b64, mime_type: "image/png" }] }] }));
    const out = await geminiProvider("key", "test-model", fetchImpl as unknown as typeof fetch).iron(input);

    expect(out.mime).toBe("image/png");
    expect(out.bytes.byteLength).toBe(300);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toContain("/v1beta/interactions");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("key");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("test-model");
    expect(body.input[0].text).toBe(IRON_PROMPT);
    expect(body.input[1]).toMatchObject({ type: "image", mime_type: "image/jpeg", data: Buffer.from(input.bytes).toString("base64") });
    expect(body).toMatchObject({ store: false, response_format: { aspect_ratio: "1:1", image_size: "2K" } });
  });

  it("asks for the shape of the input so the model does not reframe the garment", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => json({ steps: [{ content: [{ type: "image", data: b64 }] }] }));
    const provider = geminiProvider("key", "test-model", fetchImpl);
    const shapes = [[1176, 1568, "3:4"], [1568, 1176, "4:3"], [1525, 1590, "1:1"]] as const;

    for (const [width, height] of shapes) await provider.iron(await photo(width, height));

    expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(init!.body as string).response_format.aspect_ratio))
      .toEqual(shapes.map(([, , ratio]) => ratio));
  });

  it("tells the model not to hide real wear", () => {
    expect(IRON_PROMPT).toMatch(/Do NOT repair, hide or soften stains, holes/);
  });

  it("sends the validated protected prompt when asked, and it keeps every protection", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ steps: [{ content: [{ type: "image", data: b64 }] }] }));
    await geminiProvider("key", "test-model", fetchImpl as unknown as typeof fetch, PROTECTED_IRON_PROMPT).iron(input);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body as string).input[0].text).toBe(PROTECTED_IRON_PROMPT);
    for (const word of ["logos", "lettering", "stains", "holes", "pilling", "Never redraw prints", "Leave ambiguous marks untouched"]) {
      expect(PROTECTED_IRON_PROMPT).toContain(word);
    }
  });

  it("fails clearly when unconfigured, on HTTP errors and when no image comes back", async () => {
    await expect(geminiProvider("", "m").iron(input)).rejects.toMatchObject({ status: 501 });
    const http = vi.fn().mockResolvedValue(new Response("quota", { status: 429 }));
    await expect(geminiProvider("k", "m", http as unknown as typeof fetch).iron(input)).rejects.toMatchObject({ status: 429 });
    const none = vi.fn().mockResolvedValue(json({ steps: [{ content: [{ type: "text", text: "no" }] }] }));
    await expect(geminiProvider("k", "m", none as unknown as typeof fetch).iron(input)).rejects.toBeInstanceOf(RetouchError);
  });

  it("uses only valid protection boxes from a completed detector response", async () => {
    const detector = (finishReason: string, box_2d: number[]) =>
      json({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify({ items: [{ box_2d }] }) }] } }] });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(detector("STOP", [10, 20, 200, 300]))
      .mockResolvedValueOnce(detector("MAX_TOKENS", [10, 20, 200, 300]))
      .mockResolvedValueOnce(detector("STOP", [10, 20, 9, 300]));
    const provider = geminiProvider("key", "test-model", fetchImpl);

    await expect(provider.protect(input)).resolves.toEqual([[10, 20, 200, 300]]);
    await expect(provider.protect(input)).rejects.toThrow();
    await expect(provider.protect(input)).rejects.toBeInstanceOf(RetouchError);
  });
});

describe("photoroomProvider", () => {
  it("asks for ironing without removing the background", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(new Uint8Array([9, 9]), { headers: { "content-type": "image/png" } }));
    const out = await photoroomProvider("pr-key", fetchImpl as unknown as typeof fetch).iron(input);

    expect(out).toEqual({ bytes: new Uint8Array([9, 9]), mime: "image/png" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://image-api.photoroom.com/v2/edit");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("pr-key");
    const form = init.body as FormData;
    expect(form.get("ironing.mode")).toBe("ai.auto");
    expect(form.get("removeBackground")).toBe("false");
    expect(form.get("imageFile")).toBeInstanceOf(Blob);
  });

  it("surfaces provider errors", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("nope", { status: 402 }));
    await expect(photoroomProvider("k", fetchImpl as unknown as typeof fetch).iron(input)).rejects.toMatchObject({ status: 402 });
    await expect(photoroomProvider("").iron(input)).rejects.toMatchObject({ status: 501 });
  });
});
