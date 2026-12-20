import { PROTECTED_IRON_PROMPT } from "./gemini";
import { RetouchError, type ProtectedRetouchProvider, type RetouchImage } from "./types";

/**
 * Qwen-Image-Edit-2511 (Q2_K GGUF) through a ComfyUI running on THIS machine, the configuration measured in
 * S7 (768 px, 16 steps). It only produces the guide: boxes still come from the Gemini detector, and the
 * protected blend (applyProtectedIron) is unchanged. A hosted server (Vercel) has no GPU, so the model is
 * reported as unavailable there instead of failing halfway.
 */
export const QWEN_UNET = "qwen-image-edit-2511-Q2_K.gguf";
export const QWEN_TEXT_ENCODER = "qwen_2.5_vl_7b_fp8_scaled.safetensors";
export const QWEN_VAE = "qwen_image_vae.safetensors";
const BASE_SEED = 20261215;
const SIDE = 768;
const STEPS = 16;
const STATUS_TIMEOUT_MS = 2_500;
const IMAGE_TIMEOUT_MS = 15 * 60_000;
const POLL_MS = 1_500;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** ComfyUI must be on this machine: the photos never leave it and nothing remote is trusted. */
export function comfyBaseUrl(raw = process.env.COMFYUI_URL || "http://127.0.0.1:8188"): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export interface LocalModelStatus {
  available: boolean;
  reason?: string;
}

async function getJson(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** True only when ComfyUI answers, reports a CUDA device and has the Qwen weights. */
export async function localQwenStatus(fetchImpl: typeof fetch = fetch, rawUrl?: string): Promise<LocalModelStatus> {
  const base = comfyBaseUrl(rawUrl);
  if (!base) return { available: false, reason: "COMFYUI_URL debe apuntar a este mismo equipo (127.0.0.1 o localhost)." };
  try {
    const stats = (await getJson(fetchImpl, `${base}/system_stats`, STATUS_TIMEOUT_MS)) as { devices?: Array<{ type?: string }> };
    if (!stats.devices?.some((device) => device.type === "cuda")) {
      return { available: false, reason: "No hay tarjeta gráfica disponible: ComfyUI no reporta ninguna GPU NVIDIA." };
    }
    const info = (await getJson(fetchImpl, `${base}/object_info/UnetLoaderGGUF`, STATUS_TIMEOUT_MS)) as {
      UnetLoaderGGUF?: { input?: { required?: { unet_name?: [string[]] } } };
    };
    const files = info.UnetLoaderGGUF?.input?.required?.unet_name?.[0];
    if (!files) return { available: false, reason: "A ComfyUI le falta el complemento ComfyUI-GGUF." };
    if (!files.includes(QWEN_UNET)) return { available: false, reason: `A ComfyUI le falta el modelo ${QWEN_UNET}.` };
    return { available: true };
  } catch {
    return { available: false, reason: "No hay tarjeta gráfica disponible: ComfyUI no responde en este equipo." };
  }
}

type Node = { class_type: string; inputs: Record<string, unknown> };

/** The graph validated in S7 (scripts/lab/s7/bench-local.py, qwen branch). */
export function qwenEditWorkflow(imageName: string, seed: number, prompt = PROTECTED_IRON_PROMPT): Record<string, Node> {
  const node = (class_type: string, inputs: Record<string, unknown>): Node => ({ class_type, inputs });
  return {
    "1": node("LoadImage", { image: imageName }),
    "2": node("ImageScale", { image: ["1", 0], upscale_method: "lanczos", width: SIDE, height: SIDE, crop: "disabled" }),
    "3": node("VAELoader", { vae_name: QWEN_VAE }),
    "4": node("VAEEncode", { pixels: ["2", 0], vae: ["3", 0] }),
    "5": node("CLIPLoader", { clip_name: QWEN_TEXT_ENCODER, type: "qwen_image", device: "default" }),
    "6": node("TextEncodeQwenImageEditPlus", { clip: ["5", 0], vae: ["3", 0], image1: ["2", 0], prompt }),
    "7": node("TextEncodeQwenImageEditPlus", { clip: ["5", 0], vae: ["3", 0], image1: ["2", 0], prompt: "" }),
    "8": node("FluxKontextMultiReferenceLatentMethod", { conditioning: ["6", 0], reference_latents_method: "index_timestep_zero" }),
    "9": node("FluxKontextMultiReferenceLatentMethod", { conditioning: ["7", 0], reference_latents_method: "index_timestep_zero" }),
    "10": node("UnetLoaderGGUF", { unet_name: QWEN_UNET }),
    "11": node("KSampler", {
      model: ["15", 0], positive: ["8", 0], negative: ["9", 0], latent_image: ["4", 0],
      seed, steps: STEPS, cfg: 4.0, sampler_name: "euler", scheduler: "simple", denoise: 1.0,
    }),
    "12": node("VAEDecode", { samples: ["11", 0], vae: ["3", 0] }),
    "13": node("SaveImage", { images: ["12", 0], filename_prefix: "sale-enzo-iron" }),
    "14": node("ModelSamplingAuraFlow", { model: ["10", 0], shift: 3.1 }),
    "15": node("CFGNorm", { model: ["14", 0], strength: 1.0 }),
  };
}

export interface QwenLocalOptions {
  /** Changes the seed so a retry of the same photo is a different guide. */
  attempt?: number;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

/** Guide from local Qwen; the protection boxes are delegated to `detector` (Gemini). */
export function qwenLocalProvider(detector: ProtectedRetouchProvider, options: QwenLocalOptions = {}): ProtectedRetouchProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? IMAGE_TIMEOUT_MS;
  const base = comfyBaseUrl(options.baseUrl);

  return {
    name: "qwen-local",
    protect: (input) => detector.protect(input),
    async iron(input: RetouchImage): Promise<RetouchImage> {
      if (!base) throw new RetouchError("COMFYUI_URL debe apuntar a este mismo equipo", 501);
      const name = `sale-enzo-${crypto.randomUUID()}.jpg`;
      const form = new FormData();
      form.append("image", new Blob([Buffer.from(input.bytes)], { type: input.mime }), name);
      form.append("type", "input");
      form.append("overwrite", "true");
      const upload = await fetchImpl(`${base}/upload/image`, { method: "POST", body: form, signal: AbortSignal.timeout(30_000) });
      if (!upload.ok) throw new RetouchError(`ComfyUI rechazó la foto (${upload.status})`, 502);
      const uploaded = (await upload.json()) as { name?: string };

      const queued = await fetchImpl(`${base}/prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: qwenEditWorkflow(uploaded.name ?? name, BASE_SEED + (options.attempt ?? 0)) }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!queued.ok) throw new RetouchError(`ComfyUI rechazó el flujo (${queued.status})`, 502);
      const { prompt_id: promptId } = (await queued.json()) as { prompt_id?: string };
      if (!promptId) throw new RetouchError("ComfyUI no devolvió un identificador de trabajo", 502);

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const history = (await getJson(fetchImpl, `${base}/history/${promptId}`, 10_000)) as Record<string, {
          status?: { status_str?: string };
          outputs?: Record<string, { images?: Array<{ filename: string; subfolder: string; type: string }> }>;
        }>;
        const entry = history[promptId];
        if (entry) {
          if (entry.status?.status_str && entry.status.status_str !== "success") {
            throw new RetouchError("ComfyUI no pudo generar la guía", 502);
          }
          const image = entry.outputs?.["13"]?.images?.[0];
          if (!image) throw new RetouchError("ComfyUI no devolvió una imagen", 502);
          const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
          const file = await fetchImpl(`${base}/view?${query}`, { signal: AbortSignal.timeout(60_000) });
          if (!file.ok) throw new RetouchError(`No se pudo leer la guía de ComfyUI (${file.status})`, 502);
          return { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.headers.get("content-type") ?? "image/png" };
        }
        await sleep(POLL_MS);
      }
      throw new RetouchError("La GPU local tardó demasiado en generar la guía", 504);
    },
  };
}
