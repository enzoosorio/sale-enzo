@echo off
setlocal
set "S7_DIR=%~dp0"
for %%D in ("%S7_DIR%..\..\..\..\..\..\ingest\tools\s7-comfy-0.49.0") do set "COMFY_PORTABLE=%%~fD"
cd /d "%COMFY_PORTABLE%"
".\python_embeded\python.exe" -s ".\ComfyUI\main.py" --windows-standalone-build --offline --disable-assets --listen 127.0.0.1 --port 8197 --lowvram --reserve-vram 0.8 --fast-disk --disable-pinned-memory --extra-model-paths-config "%S7_DIR%setup\s7_model_paths.yaml" --input-directory "%S7_DIR%local-benchmark\input" --output-directory "%S7_DIR%local-benchmark\output"
