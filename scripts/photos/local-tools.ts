import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { greenScreen } from "@/lib/capture/greenScreen";
import type { CutoutEngine } from "@/lib/capture/localRenditions";

export const CUTOUT_ENGINES = ["green", "birefnet", "imgly"] as const;
export type EngineName = typeof CUTOUT_ENGINES[number];

const toolLoader = (toolsDir: string) => createRequire(join(toolsDir, "package.json"));

function requireTool<T>(toolsDir: string, name: string): T {
  try {
    return toolLoader(toolsDir)(name) as T;
  } catch (cause) {
    const details = cause instanceof Error ? ` ${cause.message}` : "";
    throw new Error(`No se pudo cargar ${name} desde ${toolsDir}.${details}`, { cause });
  }
}

interface RawImage {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array | Uint8ClampedArray;
  resize(width: number, height: number): Promise<RawImage>;
}

interface MaskTensor {
  sigmoid(): MaskTensor;
  mul(value: number): MaskTensor;
  to(dtype: "uint8"): MaskTensor;
}

interface Transformers {
  env: { cacheDir?: string };
  AutoModel: { from_pretrained(id: string, options: { dtype: "fp32" }): Promise<
    (input: { input_image: unknown }) => Promise<{ output_image: MaskTensor[] }>
  > };
  AutoProcessor: { from_pretrained(id: string): Promise<(image: RawImage) => Promise<{ pixel_values: unknown }>> };
  RawImage: {
    fromBlob(blob: Blob): Promise<RawImage>;
    fromTensor(tensor: MaskTensor): RawImage;
  };
}

export async function loadCutoutEngine(name: EngineName, toolsDir: string): Promise<CutoutEngine> {
  if (name === "green") return greenScreen;
  if (name === "imgly") {
    const name = "@imgly/background-removal-node";
    const { removeBackground } = requireTool<{
      removeBackground(input: Blob, config: { model: "medium"; publicPath: string; output: { format: "image/png" } }): Promise<Blob>;
    }>(toolsDir, name);
    const publicPath = pathToFileURL(dirname(toolLoader(toolsDir).resolve(name)) + sep).href;
    return async (jpeg) => {
      const image = new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" });
      return (await removeBackground(image, { model: "medium", publicPath, output: { format: "image/png" } })).arrayBuffer();
    };
  }

  const { env, AutoModel, AutoProcessor, RawImage } = requireTool<Transformers>(toolsDir, "@huggingface/transformers");
  env.cacheDir = join(toolsDir, "models");
  const id = "onnx-community/BiRefNet_lite-ONNX";
  const [model, processor] = await Promise.all([
    AutoModel.from_pretrained(id, { dtype: "fp32" }),
    AutoProcessor.from_pretrained(id),
  ]);
  return async (jpeg) => {
    const image = await RawImage.fromBlob(new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }));
    const { pixel_values } = await processor(image);
    const { output_image } = await model({ input_image: pixel_values });
    const mask = await RawImage.fromTensor(output_image[0].sigmoid().mul(255).to("uint8"))
      .resize(image.width, image.height);
    if (mask.channels !== 1) throw new Error("BiRefNet no devolvió una máscara de un canal.");
    const png = await sharp(jpeg).joinChannel(Buffer.from(mask.data), {
      raw: { width: image.width, height: image.height, channels: 1 },
    }).png().toBuffer();
    return new Uint8Array(png).buffer;
  };
}

/** Sharp's bundled libvips handles AVIF but may not decode iPhone HEVC. */
export async function sourceBytes(bytes: Uint8Array, name: string, toolsDir: string) {
  if (!/\.hei[cf]$/i.test(name)) return bytes;
  try {
    return await sharp(bytes).autoOrient().png().toBuffer();
  } catch {
    const decode = requireTool<(input: { buffer: Uint8Array }) => Promise<{
      width: number;
      height: number;
      data: Uint8ClampedArray;
    }>>(toolsDir, "heic-decode");
    const { width, height, data } = await decode({ buffer: bytes });
    return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
      raw: { width, height, channels: 4 },
    }).png().toBuffer();
  }
}
