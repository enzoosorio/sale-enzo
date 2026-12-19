$ErrorActionPreference = 'Stop'
$base = Join-Path (Get-Location) 'ingest/iron-lab/s7'
$models = Join-Path $base 'ComfyUI/models'
$stage = Join-Path $base 'setup'
$items = @(
  [pscustomobject]@{ Name='ComfyUI_windows_portable_nvidia.7z'; Dir=$stage; Url='https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_nvidia.7z' }
  [pscustomobject]@{ Name='t5-v1_1-xxl-encoder-Q4_K_M.gguf'; Dir=(Join-Path $models 'text_encoders'); Url='https://huggingface.co/city96/t5-v1_1-xxl-encoder-gguf/resolve/main/t5-v1_1-xxl-encoder-Q4_K_M.gguf' }
  [pscustomobject]@{ Name='clip_l.safetensors'; Dir=(Join-Path $models 'text_encoders'); Url='https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/clip_l.safetensors' }
  [pscustomobject]@{ Name='ae.safetensors'; Dir=(Join-Path $models 'vae'); Url='https://huggingface.co/Comfy-Org/Lumina_Image_2.0_Repackaged/resolve/main/split_files/vae/ae.safetensors' }
  [pscustomobject]@{ Name='qwen_2.5_vl_7b_fp8_scaled.safetensors'; Dir=(Join-Path $models 'text_encoders'); Url='https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors' }
  [pscustomobject]@{ Name='qwen_image_vae.safetensors'; Dir=(Join-Path $models 'vae'); Url='https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/vae/qwen_image_vae.safetensors' }
)
$items | ForEach-Object { New-Item -ItemType Directory -Path $_.Dir -Force | Out-Null }
$items | ForEach-Object -Parallel {
  $item = $_
  $path = Join-Path $item.Dir $item.Name
  if (Test-Path -LiteralPath $path) { return }
  curl.exe --disable --location --fail --silent --show-error --retry 3 --connect-timeout 20 --continue-at - --output "$path.part" $item.Url
  if ($LASTEXITCODE -ne 0) { throw "Error descargando $($item.Name): $LASTEXITCODE" }
  Move-Item -LiteralPath "$path.part" -Destination $path
  Get-Item -LiteralPath $path | Select-Object Name,Length
} -ThrottleLimit 3
