"""Run S7 edits through the local ComfyUI API and sample Windows memory."""
import argparse
import ctypes
import json
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import psutil
from PIL import Image

BASE = Path(__file__).resolve().parent
GIT_COMMON = subprocess.check_output(
    ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=BASE, text=True,
).strip()
PORTABLE = Path(GIT_COMMON).parent / "ingest" / "tools" / "s7-comfy-0.49.0"
COMFY = PORTABLE / "ComfyUI"
RESULTS = BASE / "results"
BENCH = BASE / "local-benchmark"
INPUT = BENCH / "input"
OUTPUT = BENCH / "output"
URL = "http://127.0.0.1:8197"
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
NO_WINDOW = subprocess.CREATE_NO_WINDOW
PHOTOS = ["SE-0056", "SE-0057", "IMG-1588", "IMG-1590", "IMG-1635", "IMG-1655", "IMG-1623", "IMG-1579", "IMG-1639", "IMG-1600", "IMG-1675"]
SEED = 20261215
PROMPT = (
    "This is a documentary second-hand garment photo. Soften only wrinkle shadows on plain fabric. "
    "Preserve the exact background, framing, silhouette and colors. "
    "Preserve all logos, lettering, labels, stitching, texture, stains, holes, pilling, scuffs and wear. "
    "Never redraw prints or repair damage. Leave ambiguous marks untouched. Return only the edited image."
)


def node(class_type, **inputs):
    return {"class_type": class_type, "inputs": inputs}


def workflow(model, photo, side, steps):
    flux = model == "flux-kontext"
    graph = {
        "1": node("LoadImage", image=photo + ".jpg"),
        "2": node("ImageScale", image=["1", 0], upscale_method="lanczos", width=side, height=side, crop="disabled"),
        "3": node("VAELoader", vae_name="ae.safetensors" if flux else "qwen_image_vae.safetensors"),
        "4": node("VAEEncode", pixels=["2", 0], vae=["3", 0]),
        "10": node(
            "UnetLoaderGGUF",
            unet_name="flux1-kontext-dev-Q4_K_M.gguf" if flux else "qwen-image-edit-2511-Q2_K.gguf",
        ),
        "12": node("VAEDecode", samples=["11", 0], vae=["3", 0]),
        "13": node("SaveImage", images=["12", 0], filename_prefix=model + "." + photo),
    }
    if flux:
        graph.update({
            "5": node("DualCLIPLoaderGGUF", clip_name1="clip_l.safetensors",
                      clip_name2="t5-v1_1-xxl-encoder-Q4_K_M.gguf", type="flux"),
            "6": node("CLIPTextEncode", clip=["5", 0], text=PROMPT),
            "7": node("ReferenceLatent", conditioning=["6", 0], latent=["4", 0]),
            "8": node("FluxGuidance", conditioning=["7", 0], guidance=2.5),
            "9": node("EmptySD3LatentImage", width=side, height=side, batch_size=1),
        })
        sampler_model, positive, negative, latent, cfg = ["10", 0], ["8", 0], ["8", 0], ["9", 0], 1.0
    else:
        graph.update({
            "5": node("CLIPLoader", clip_name="qwen_2.5_vl_7b_fp8_scaled.safetensors", type="qwen_image", device="default"),
            "6": node("TextEncodeQwenImageEditPlus", clip=["5", 0], vae=["3", 0], image1=["2", 0], prompt=PROMPT),
            "7": node("TextEncodeQwenImageEditPlus", clip=["5", 0], vae=["3", 0], image1=["2", 0], prompt=""),
            "8": node("FluxKontextMultiReferenceLatentMethod", conditioning=["6", 0], reference_latents_method="index_timestep_zero"),
            "9": node("FluxKontextMultiReferenceLatentMethod", conditioning=["7", 0], reference_latents_method="index_timestep_zero"),
            "14": node("ModelSamplingAuraFlow", model=["10", 0], shift=3.1),
            "15": node("CFGNorm", model=["14", 0], strength=1.0),
        })
        sampler_model, positive, negative, latent, cfg = ["15", 0], ["8", 0], ["9", 0], ["4", 0], 4.0
    graph["11"] = node("KSampler", model=sampler_model, positive=positive, negative=negative, latent_image=latent,
                       seed=SEED, steps=steps, cfg=cfg, sampler_name="euler", scheduler="simple", denoise=1.0)
    return graph


def request(path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data, headers={"Content-Type": "application/json"})
    try:
        with HTTP.open(req, timeout=8) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"ComfyUI HTTP {exc.code}: {exc.read().decode()[:1800]}") from exc


def gpu_used():
    result = subprocess.run(
        ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        capture_output=True, text=True, timeout=4, creationflags=NO_WINDOW, check=True,
    )
    return int(result.stdout.splitlines()[0])


def mib(value):
    return round(value / 1024**2)


def read_memory(pid):
    virtual = psutil.virtual_memory()
    process = psutil.Process(pid).memory_info()
    try:
        vram = gpu_used()
    except (OSError, ValueError, subprocess.SubprocessError):
        vram = None
    return {"gpu_mib": vram, "ram_system_mib": mib(virtual.total - virtual.available),
            "ram_available_mib": mib(virtual.available), "ram_comfy_mib": mib(process.rss),
            "comfy_private_mib": mib(getattr(process, "private", process.vms))}


def measure_photo(server, model, photo, side, steps, cold, deadline_s, profile):
    prefix = RESULTS / f"{photo}.{model}"
    graph = workflow(model, photo, side, steps)
    graph_file = BENCH / f"{photo}.{model}.workflow.json"
    graph_file.write_text(json.dumps(graph, indent=2), encoding="utf-8")
    samples = []
    stop = threading.Event()
    start = time.perf_counter()

    def collect():
        while not stop.is_set():
            try:
                samples.append({"seconds": round(time.perf_counter() - start, 3), **read_memory(server.pid)})
            except psutil.Error:
                return
            stop.wait(0.8)

    monitor = threading.Thread(target=collect, daemon=True)
    monitor.start()
    record = {"photo": photo, "model": model, "cold": cold, "side": side, "steps": steps, "seed": SEED, "profile": profile}
    try:
        prompt_id = request("/prompt", {"prompt": graph})["prompt_id"]
        while time.perf_counter() - start < deadline_s:
            if server.poll() is not None:
                raise RuntimeError(f"ComfyUI saliÃ³ con cÃ³digo {server.returncode}")
            try:
                history = request("/history/" + prompt_id).get(prompt_id)
            except (TimeoutError, urllib.error.URLError):
                time.sleep(1)
                continue
            if history:
                status = history["status"]
                if status["status_str"] != "success":
                    raise RuntimeError(str(status["messages"])[-2200:])
                image = history["outputs"]["13"]["images"][0]
                source = (OUTPUT / image["subfolder"] / image["filename"]).resolve()
                if not source.is_relative_to(OUTPUT):
                    raise RuntimeError("Ruta de salida inesperada")
                with Image.open(source) as image_file:
                    if image_file.size != (side, side):
                        raise RuntimeError(f"TamaÃ±o de salida inesperado: {image_file.size}")
                shutil.copyfile(source, Path(str(prefix) + ".guide.png"))
                record.update(status="ok", elapsed_s=round(time.perf_counter() - start, 3))
                break
            time.sleep(0.9)
        else:
            raise TimeoutError(f"Tiempo mÃ¡ximo agotado tras {deadline_s} s")
    except (RuntimeError, TimeoutError, urllib.error.URLError, OSError, KeyError) as exc:
        record.update(status="error", error=str(exc), elapsed_s=round(time.perf_counter() - start, 3))
    finally:
        stop.set()
        monitor.join()
    for field in ("gpu_mib", "ram_system_mib", "ram_comfy_mib", "comfy_private_mib"):
        values = [row[field] for row in samples if row[field] is not None]
        record[field + "_peak"] = max(values, default=None)
    record["samples"] = len(samples)
    record["baseline"] = samples[0] if samples else None
    (BENCH / f"{photo}.{model}.samples.json").write_text(json.dumps(samples, indent=2), encoding="utf-8")
    Path(str(prefix) + ".json").write_text(json.dumps(record, indent=2), encoding="utf-8")
    print(json.dumps(record), flush=True)
    return record["status"] == "ok"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True, choices=("flux-kontext", "qwen-edit-2511"))
    parser.add_argument("--side", type=int, default=768)
    parser.add_argument("--steps", type=int, default=16)
    parser.add_argument("--timeout", type=int, default=1200)
    parser.add_argument("--reserve-vram", type=float, default=0.8)
    parser.add_argument("--disk-offload", action="store_true")
    parser.add_argument("--photos", nargs="+", choices=PHOTOS, default=PHOTOS)
    args = parser.parse_args()
    INPUT.mkdir(parents=True, exist_ok=True)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for photo in args.photos:
        shutil.copyfile(RESULTS / (photo + ".input.jpg"), INPUT / (photo + ".jpg"))

    config = BASE / "setup" / "s7_model_paths.yaml"
    cmd = [
        sys.executable, "-s", "-u", str(COMFY / "main.py"), "--windows-standalone-build",
        "--disable-auto-launch", "--offline", "--disable-assets", "--listen", "127.0.0.1", "--port", "8197",
        "--lowvram", "--reserve-vram", str(args.reserve_vram), "--extra-model-paths-config", str(config),
        "--input-directory", str(INPUT), "--output-directory", str(OUTPUT), "--preview-method", "none",
    ]
    if args.disk_offload:
        cmd += ["--fast-disk", "--disable-pinned-memory"]
    profile = "disk-offload" if args.disk_offload else "lowvram"
    log = BENCH / (args.model + ".comfy.log")
    with log.open("w", encoding="utf-8") as f:
        started = time.perf_counter()
        server = subprocess.Popen(cmd, cwd=COMFY, stdout=f, stderr=subprocess.STDOUT, creationflags=NO_WINDOW)
        try:
            while time.perf_counter() - started < 300:
                if server.poll() is not None:
                    raise RuntimeError(f"ComfyUI no iniciÃ³. VÃ©ase {log}")
                try:
                    stats = request("/system_stats")
                    startup = {"server_start_s": round(time.perf_counter() - started, 3), "system": stats}
                    (BENCH / (args.model + ".startup.json")).write_text(json.dumps(startup, indent=2), encoding="utf-8")
                    print(json.dumps(startup), flush=True)
                    break
                except urllib.error.URLError:
                    time.sleep(1)
            else:
                raise RuntimeError(f"ComfyUI no respondiÃ³. VÃ©ase {log}")
            required = ("UnetLoaderGGUF", "DualCLIPLoaderGGUF") if args.model == "flux-kontext" else ("UnetLoaderGGUF", "TextEncodeQwenImageEditPlus")
            for name in required:
                if name not in request("/object_info/" + name):
                    raise RuntimeError(f"Nodo de ComfyUI ausente: {name}")
            for index, photo in enumerate(args.photos):
                if not measure_photo(server, args.model, photo, args.side, args.steps, index == 0, args.timeout, profile):
                    return 2
        finally:
            if server.poll() is None:
                server.terminate()
                server.wait(timeout=20)
    return 0


if __name__ == "__main__":
    # Prevent idle suspend only while an active benchmark is running.
    # The display timeout and the user's power plan are untouched.
    execution_state = ctypes.windll.kernel32.SetThreadExecutionState
    execution_state(0x80000000 | 0x00000001)
    try:
        raise SystemExit(main())
    finally:
        execution_state(0x80000000)

