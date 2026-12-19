"""Run the S7 guide benchmark on an authenticated ComfyUI A40 pod."""
import argparse
import importlib.util
import json
import os
import sys
import time
import urllib.parse
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from PIL import Image

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bench_local", Path(__file__).with_name("bench-local.py"))
local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local)

RATE = .611


def workflow(model, photo):
    if model == "qwen-bf16":
        graph = local.workflow("qwen-edit-2511", photo, 1024, 16)
        graph["10"] = local.node("UNETLoader", unet_name="qwen_image_edit_2511_bf16.safetensors", weight_dtype="default")
        graph["13"]["inputs"]["filename_prefix"] = model + "." + photo
        return graph, 16

    # Single-reference path from image_flux2_klein_image_edit_4b_distilled.json.
    node = local.node
    return {
        "1": node("LoadImage", image=photo + ".jpg"),
        "2": node("ImageScale", image=["1", 0], upscale_method="lanczos", width=1024, height=1024, crop="disabled"),
        "3": node("VAELoader", vae_name="flux2-vae.safetensors"),
        "4": node("VAEEncode", pixels=["2", 0], vae=["3", 0]),
        "5": node("CLIPLoader", clip_name="qwen_3_4b.safetensors", type="flux2", device="default"),
        "6": node("CLIPTextEncode", clip=["5", 0], text=local.PROMPT),
        "7": node("ConditioningZeroOut", conditioning=["6", 0]),
        "8": node("ReferenceLatent", conditioning=["6", 0], latent=["4", 0]),
        "9": node("ReferenceLatent", conditioning=["7", 0], latent=["4", 0]),
        "10": node("UNETLoader", unet_name="flux-2-klein-4b.safetensors", weight_dtype="default"),
        "11": node("SamplerCustomAdvanced", noise=["14", 0], guider=["15", 0], sampler=["16", 0], sigmas=["17", 0], latent_image=["18", 0]),
        "12": node("VAEDecode", samples=["11", 0], vae=["3", 0]),
        "13": node("SaveImage", images=["12", 0], filename_prefix=model + "." + photo),
        "14": node("RandomNoise", noise_seed=local.SEED),
        "15": node("CFGGuider", model=["10", 0], positive=["8", 0], negative=["9", 0], cfg=1.0),
        "16": node("KSamplerSelect", sampler_name="euler"),
        "17": node("Flux2Scheduler", steps=4, width=1024, height=1024),
        "18": node("EmptyFlux2LatentImage", width=1024, height=1024, batch_size=1),
    }, 4


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True, choices=("qwen-bf16", "flux2-klein-4b"))
    parser.add_argument("--results", required=True, type=Path)
    parser.add_argument("--photos", nargs="+", choices=local.PHOTOS, default=local.PHOTOS)
    parser.add_argument("--deadline", type=int, default=1800)
    args = parser.parse_args()
    url = os.environ["COMFYUI_URL"].rstrip("/")
    authorization = "Bearer " + os.environ["COMFYUI_PASSWORD"]

    def request(path, data=None, content_type="application/json", raw=False):
        req = urllib.request.Request(url + path, data=data, headers={"Authorization": authorization, "Content-Type": content_type, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) PowerShell/7.5"})
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                return response.read() if raw else json.load(response)
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"ComfyUI HTTP {exc.code}: {exc.read().decode(errors='replace')[:1500]}") from None

    def upload(photo):
        name = photo + ".jpg"
        boundary = uuid.uuid4().hex
        body = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\nContent-Type: image/jpeg\r\n\r\n'.encode()
                + (args.results / (photo + ".input.jpg")).read_bytes()
                + f'\r\n--{boundary}--\r\n'.encode())
        return request("/upload/image", body, f"multipart/form-data; boundary={boundary}")["name"]

    deadline = time.monotonic() + args.deadline
    for photo in args.photos:
        prefix = args.results / (photo + "." + args.model)
        meta = prefix.with_suffix(prefix.suffix + ".json")
        guide = prefix.with_suffix(prefix.suffix + ".guide.png")
        if meta.exists() and guide.exists() and json.loads(meta.read_text())["status"] == "ok":
            continue
        if time.monotonic() >= deadline:
            raise TimeoutError("Batch deadline reached")
        graph, steps = workflow(args.model, photo)
        graph["1"]["inputs"]["image"] = upload(photo)
        prefix.with_suffix(prefix.suffix + ".workflow.json").write_text(json.dumps(graph, indent=2))
        start = time.monotonic()
        record = {"photo": photo, "model": args.model, "side": 1024, "steps": steps, "seed": local.SEED, "profile": "runpod-a40"}
        try:
            prompt_id = request("/prompt", json.dumps({"prompt": graph}).encode())["prompt_id"]
            print(f"Queued {photo}: {prompt_id}", flush=True)
            while time.monotonic() < deadline:
                history = request("/history/" + prompt_id).get(prompt_id)
                if history:
                    if history["status"]["status_str"] != "success":
                        raise RuntimeError(str(history["status"]["messages"])[-1800:])
                    image = history["outputs"]["13"]["images"][0]
                    guide.write_bytes(request("/view?" + urllib.parse.urlencode(image), raw=True))
                    with Image.open(guide) as decoded:
                        if decoded.size != (1024, 1024):
                            raise ValueError(f"Unexpected size: {decoded.size}")
                    elapsed = round(time.monotonic() - start, 3)
                    record.update(status="ok", elapsed_s=elapsed, usdOverride=elapsed * RATE / 3600)
                    break
                time.sleep(2)
            else:
                raise TimeoutError("Batch deadline reached")
        except Exception as exc:
            record.update(status="error", error=str(exc), elapsed_s=round(time.monotonic() - start, 3))
            raise
        finally:
            meta.write_text(json.dumps(record, indent=2))
            print(json.dumps(record), flush=True)


if __name__ == "__main__":
    main()
