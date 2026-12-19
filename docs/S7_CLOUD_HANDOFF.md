# S7 · Traspaso: prueba de Qwen y FLUX.2 en GPU de nube (RunPod)

**Cierre (19 de diciembre de 2026):** prueba completada, 22/22 guías descargadas y mezcla H evaluada. Ver la tercera ronda en [IRON_MODEL_RESEARCH.md](IRON_MODEL_RESEARCH.md). La A40 quedó detenida con gasto de cuenta actual de US$0,000/h y saldo US$9,42. La eliminación definitiva del pod quedó pendiente de autorización adicional.

Escrito el 19 de diciembre de 2026 para quien continúe la tarea en otro agente (Codex). Responde siempre en español; vocabulario peruano («polo»). Rama `claudio/s7-modelos-planchado-a4e399`, worktree `C:\Users\enzoo\Documents\enzoosorio\sale-enzo\.claude\worktrees\s7-modelos-planchado-a4e399`. Lee primero `docs/IRON_MODEL_RESEARCH.md` (resultados y decisiones) y `docs/IRON_LAB.md` (modo H).

## Estado

- Nano Banana 2.1 es el modelo principal (tiempo real y lote con la Batch API). Qwen local (Q2, GGUF) es opcional para reprocesar. Selector de dos ejes pendiente de diseño: modelo × fuerza (H / H+, que es el preset `strong` de `src/lib/retouch/tuning.ts`).
- Falta **una sola prueba**: Qwen-Image-Edit-2511 sin cuantizar y FLUX.2 klein 4B en una GPU de nube, con las mismas 11 fotos y el mismo modo H, para ver si mejora lo suficiente frente a Nano Banana 2.1 (~US$0,02 por foto en lote). Si no mejora claramente, se cierra S7 con Nano Banana 2.1 más Qwen local.
- No se probarán fal.ai, Replicate ni otros proveedores (decisión del dueño). FLUX.2 klein 9B queda descartado: licencia no comercial y el paquete de ComfyUI no trae el modelo principal.

## El pod de RunPod (lo creó el dueño)

- GPU A40 de 48 GB, 50 GB de RAM, On-Demand, ~US$0,61/h (GPU US$0,59 más disco US$0,021). Plantilla ComfyUI 0.48.0, CUDA 13.2. Disco de contenedor de 150 GB: **se borra al detener el pod**.
- Modelos ya descargados en `/workspace/runpod-slim/ComfyUI/models/`:
  - `diffusion_models/qwen_image_edit_2511_bf16.safetensors` (40,9 GB) y `diffusion_models/flux-2-klein-4b.safetensors` (7,8 GB)
  - `text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors` (9,4 GB) y `text_encoders/qwen_3_4b.safetensors` (8,0 GB)
  - `vae/qwen_image_vae.safetensors` y `vae/flux2-vae.safetensors`
  - El último comando (`flux2-vae`) y el `du` final estaban pendientes de terminar al cierre de esta sesión: comprobar que existan los seis archivos.
- La URL pública de ComfyUI (`https://<id-del-pod>-8188.proxy.runpod.net`) **se la da el dueño en el chat**. No la escribas en archivos versionados ni en commits. Cualquiera que tenga la URL puede usar ese ComfyUI; sin contraseña.
- **El pod cobra mientras exista**, trabaje o no. Al terminar la prueba, el dueño debe **terminarlo** (no solo detenerlo). Avísale. Descargar de nuevo los modelos toma unos 4 minutos (400 MB/s), es barato.

## Reglas de esta tarea

- Tope de gasto de nube: **US$2 en total** (la cuenta tiene US$10 de crédito y es del dueño). Avisa del gasto estimado antes de cada tanda.
- No uses llaves, contraseñas ni tokens que no estén ya en `.env`; nunca los imprimas ni los escribas en archivos. No escribas en la base Supabase ni en R2. Nada cambia en producción.
- Logos y texto nunca deben cambiar; el desgaste no debe ocultarse; solo fotos frontal y trasera con recorte. Un modelo solo sirve como **guía** dentro del modo H (la luz por arruga se multiplica sobre los píxeles originales) o con las mismas cajas protegidas.
- Commits pequeños en esta rama. Sin push ni PR. Termina con el hash.

## Cómo reproducir la prueba (ya existe todo el código local)

Carpeta de trabajo (fuera de git, está en `.gitignore`): `ingest/iron-lab/s7/`. Copias versionadas de los scripts en `scripts/lab/s7/`.

- **Fotos:** las 11 de la comparativa. Las entradas JPEG de 1280×1280 que se mandaron a Gemini están en `ingest/iron-lab/s7/results/<id>.input.jpg` (SE-0056, SE-0057, IMG-1588, IMG-1590, IMG-1635, IMG-1655, IMG-1623, IMG-1579, IMG-1639, IMG-1600, IMG-1675). Los recortes y las cajas (`*.boxes.json`) salen de `ingest/iron-lab/real/tanda-02/` del checkout principal `C:\Users\enzoo\Documents\enzoosorio\sale-enzo`; el mapeo foto → recorte → cajas está en `render.ts` (arreglo `samples`).
- **Flujo local de Qwen:** `scripts/lab/s7/bench-local.py` arma el grafo de ComfyUI (`workflow()`), con `TextEncodeQwenImageEditPlus`, `FluxKontextMultiReferenceLatentMethod` (`index_timestep_zero`), `ModelSamplingAuraFlow` (shift 3,1), `CFGNorm` y KSampler (euler, simple, cfg 4, 16 pasos, semilla 20261215). Para la nube, cambia `UnetLoaderGGUF` por el cargador normal `UNETLoader` con `qwen_image_edit_2511_bf16.safetensors`, usa 1024 px y deja de arrancar el servidor propio: apunta `URL` al ComfyUI remoto, sube cada entrada con `POST /upload/image` y descarga la salida con `GET /view`. La medición de memoria con `psutil` y `nvidia-smi` no aplica a distancia; mide solo segundos por foto.
- **FLUX.2 klein 4B:** el flujo de ComfyUI para edición con imagen de referencia está en las plantillas de la propia instalación (menú Templates del ComfyUI del pod; busca «Flux.2 Klein»). Usa ese grafo como base, exporta el JSON y automatízalo por API. Prompt: el mismo `PROTECTED_IRON_PROMPT` de `src/lib/retouch/gemini.ts`.
- **Mezcla H y métricas:** `ingest/iron-lab/s7/render.ts` (copia en `scripts/lab/s7/`). Añade a `models` una entrada por modelo nuevo con `local: true` y, para cada muestra, el archivo `results/<id>.<modelo>.json` con `status`, `elapsed_s`, `side` y `steps`, más `results/<id>.<modelo>.guide.png`. Se ejecuta con `S7_ROOT=C:/Users/enzoo/Documents/enzoosorio/sale-enzo` y `node --conditions=react-server --import tsx ingest/iron-lab/s7/render.ts`. Genera `metrics.json` y `comparativa.html`.
- **Métricas que ya usamos:** reducción de contraste de luminancia en un rectángulo de tela lisa, cambios dentro de las cajas (deben ser 0), cambios de alfa (0), cambio de cromaticidad, segundos por foto y costo. Limitaciones conocidas y por qué no son concluyentes están en el documento principal.

## Qué entregar

1. Una tabla nueva en `docs/IRON_MODEL_RESEARCH.md` con Qwen bf16 y FLUX.2 klein 4B (segundos por foto en A40, costo por foto, reducción de contraste por foto, comparación con Nano Banana 2.1 y Qwen Q2) y una conclusión honesta: ¿mejora lo bastante como para justificar la nube?
2. Gasto real de RunPod (lo ve el dueño en Billing).
3. Hash del commit. Recordar al dueño terminar el pod.
