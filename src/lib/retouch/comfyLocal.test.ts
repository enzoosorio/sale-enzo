import { describe, expect, it } from "vitest";
import { comfyBaseUrl, localQwenStatus, qwenEditWorkflow, qwenLocalProvider, QWEN_UNET } from "./comfyLocal";
import { DEFAULT_IRON_MODEL, ironModelSchema } from "./models";
import { RetouchError, type ProtectedRetouchProvider } from "./types";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake ComfyUI: routes by path. */
function comfy(handlers: Record<string, (init?: RequestInit) => Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const handler = handlers[url.pathname];
    if (!handler) throw new Error("sin conexión " + url.pathname);
    return handler(init);
  }) as typeof fetch;
}

const gpu = { devices: [{ type: "cuda", name: "cuda:0 NVIDIA GeForce RTX 4060 Laptop GPU" }] };
const gguf = (files: string[]) => ({ UnetLoaderGGUF: { input: { required: { unet_name: [files] } } } });

describe("model axis", () => {
  it("defaults to Nano Banana 2.1 and rejects unknown models", () => {
    expect(ironModelSchema.parse(undefined)).toBe(DEFAULT_IRON_MODEL);
    expect(ironModelSchema.parse("qwen-local")).toBe("qwen-local");
    expect(ironModelSchema.safeParse("flux").success).toBe(false);
  });
});

describe("comfyBaseUrl", () => {
  it("accepts only this machine", () => {
    expect(comfyBaseUrl("http://127.0.0.1:8188")).toBe("http://127.0.0.1:8188");
    expect(comfyBaseUrl("http://localhost:8197")).toBe("http://localhost:8197");
    expect(comfyBaseUrl("https://abc-8188.proxy.runpod.net")).toBeNull();
    expect(comfyBaseUrl("http://192.168.1.20:8188")).toBeNull();
    expect(comfyBaseUrl("no es una url")).toBeNull();
  });
});

describe("localQwenStatus", () => {
  it("is available with a CUDA device and the Qwen weights", async () => {
    const fetchImpl = comfy({ "/system_stats": () => json(gpu), "/object_info/UnetLoaderGGUF": () => json(gguf([QWEN_UNET])) });
    expect(await localQwenStatus(fetchImpl, "http://127.0.0.1:8188")).toEqual({ available: true });
  });

  it("explains a missing GPU", async () => {
    const fetchImpl = comfy({ "/system_stats": () => json({ devices: [{ type: "cpu" }] }) });
    const status = await localQwenStatus(fetchImpl, "http://127.0.0.1:8188");
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/tarjeta gráfica/);
  });

  it("explains an unreachable ComfyUI", async () => {
    const status = await localQwenStatus(comfy({}), "http://127.0.0.1:8188");
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/tarjeta gráfica/);
  });

  it("explains missing weights", async () => {
    const fetchImpl = comfy({ "/system_stats": () => json(gpu), "/object_info/UnetLoaderGGUF": () => json(gguf(["otro.gguf"])) });
    const status = await localQwenStatus(fetchImpl, "http://127.0.0.1:8188");
    expect(status.available).toBe(false);
    expect(status.reason).toContain(QWEN_UNET);
  });

  it("refuses a remote ComfyUI without calling it", async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls++; return json({}); }) as typeof fetch;
    const status = await localQwenStatus(fetchImpl, "https://x-8188.proxy.runpod.net");
    expect(status.available).toBe(false);
    expect(calls).toBe(0);
  });
});

describe("qwenEditWorkflow", () => {
  it("uses the S7 configuration", () => {
    const graph = qwenEditWorkflow("foto.jpg", 7);
    expect(graph["1"].inputs.image).toBe("foto.jpg");
    expect(graph["10"].inputs.unet_name).toBe(QWEN_UNET);
    expect(graph["11"].inputs).toMatchObject({ seed: 7, steps: 16, cfg: 4, sampler_name: "euler", scheduler: "simple" });
    expect(graph["2"].inputs).toMatchObject({ width: 768, height: 768 });
    expect(graph["6"].inputs.prompt).toMatch(/Soften only wrinkle shadows/);
  });
});

describe("qwenLocalProvider", () => {
  const detector: ProtectedRetouchProvider = {
    name: "gemini",
    iron: async () => { throw new Error("no debe llamarse"); },
    protect: async () => [[1, 2, 3, 4]],
  };
  const input = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg" };
  const png = new Uint8Array([137, 80, 78, 71]);

  it("uploads, queues, waits and returns the guide; boxes come from the detector", async () => {
    let polls = 0;
    let queued: { prompt: Record<string, { inputs: Record<string, unknown> }> } | undefined;
    const fetchImpl = comfy({
      "/upload/image": () => json({ name: "subida.jpg" }),
      "/prompt": (init) => { queued = JSON.parse(String(init?.body)); return json({ prompt_id: "abc" }); },
      "/history/abc": () => (++polls < 3 ? json({}) : json({ abc: { status: { status_str: "success" }, outputs: { "13": { images: [{ filename: "g.png", subfolder: "", type: "output" }] } } } })),
      "/view": () => new Response(png, { headers: { "content-type": "image/png" } }),
    });
    const provider = qwenLocalProvider(detector, { fetchImpl, baseUrl: "http://127.0.0.1:8188", sleep: async () => undefined, attempt: 2 });
    expect(provider.name).toBe("qwen-local");
    const guide = await provider.iron(input);
    expect(Array.from(guide.bytes)).toEqual(Array.from(png));
    expect(guide.mime).toBe("image/png");
    expect(polls).toBe(3);
    expect(queued?.prompt["1"].inputs.image).toBe("subida.jpg");
    expect(queued?.prompt["11"].inputs.seed).toBe(20261215 + 2);
    expect(await provider.protect(input)).toEqual([[1, 2, 3, 4]]);
  });

  it("fails clearly when ComfyUI reports an error", async () => {
    const fetchImpl = comfy({
      "/upload/image": () => json({ name: "x.jpg" }),
      "/prompt": () => json({ prompt_id: "abc" }),
      "/history/abc": () => json({ abc: { status: { status_str: "error" } } }),
    });
    const provider = qwenLocalProvider(detector, { fetchImpl, baseUrl: "http://127.0.0.1:8188", sleep: async () => undefined });
    await expect(provider.iron(input)).rejects.toBeInstanceOf(RetouchError);
  });

  it("gives up after the timeout", async () => {
    const fetchImpl = comfy({
      "/upload/image": () => json({ name: "x.jpg" }),
      "/prompt": () => json({ prompt_id: "abc" }),
      "/history/abc": () => json({}),
    });
    const provider = qwenLocalProvider(detector, { fetchImpl, baseUrl: "http://127.0.0.1:8188", sleep: async () => undefined, timeoutMs: 0 });
    await expect(provider.iron(input)).rejects.toMatchObject({ status: 504 });
  });

  it("refuses a remote server", async () => {
    const provider = qwenLocalProvider(detector, { baseUrl: "https://remoto.example.com" });
    await expect(provider.iron(input)).rejects.toBeInstanceOf(RetouchError);
  });
});
