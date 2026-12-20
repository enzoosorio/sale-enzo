# S7 · Comparativa de modelos de planchado

15–19 de diciembre de 2026 · Base `72388e2` de `integracion/capture`

**Entre los dos modelos de Gemini, Nano Banana 2.1 atenuó más los pliegues.** Con el modo H estándar, la diferencia se ve sobre todo en la Adidas blanca SE-0056 y la North Face roja IMG-1588. Flash Lite Image fue más rápido y barato por foto y dejó intacta buena parte de los pliegues visibles. Ambas variantes mantuvieron la transparencia y los píxeles evaluados dentro de las cajas. La prueba local compara estas salidas con FLUX Kontext y Qwen Image Edit 2511.

[Hoja lado a lado con ampliaciones](../ingest/iron-lab/s7/results/comparativa.html) · [Hoja en JPG](../ingest/iron-lab/s7/results/comparativa.jpg) · [Métricas por foto y modelo](../ingest/iron-lab/s7/results/metrics.json)

## Prueba

- Ocho solicitudes exitosas a Gemini Interactions, una por combinación de foto y modelo, con guías de 1024 × 1024 y sin reintentos. Se usaron el mismo recorte, el prompt protegido y los parámetros de H estándar por foto. El campo de luz se aplicó al recorte original. Las guías se guardaron como JPEG con calidad 97 para el procesamiento local.
- SE-0056 y SE-0057 son los frontales de captura. Se marcaron manualmente diez zonas en SE-0056 (logo, cuello y bandas) y tres en SE-0057 (cuello, Nike y DRI-FIT). Se aplicaron las mismas marcas a ambas variantes.
- IMG-1588 (rojo saturado) e IMG-1590 (North Face con lema pequeño debajo de un estampado grande) usaron, respectivamente, dos cajas y una caja de la tanda 02, vinculadas al mismo ID de recorte. IMG-1590 aporta texto pequeño y los otros recortes incluyen logos compactos. No hubo llamadas al detector.
- La hoja interactiva incluye los planchados previos de SE-0056, SE-0057 e IMG-1588 como referencia visual. Las métricas comparan cada resultado contra su recorte original.

## Resultados Gemini

| Foto | Tiempo Flash Lite | Tiempo Nano Banana 2.1 | Reducción de contraste Flash Lite | Reducción de contraste Nano Banana 2.1 | Píxeles evaluados en cajas, por variante |
| --- | ---: | ---: | ---: | ---: | ---: |
| SE-0056 | 6,10 s | 11,91 s | −0,4 % | 15,8 % | 155 780 |
| SE-0057 | 4,93 s | 11,48 s | −2,2 % | 7,1 % | 37 177 |
| IMG-1588 | 4,53 s | 10,59 s | −4,0 % | 27,4 % | 11 829 |
| IMG-1590 | 5,39 s | 11,41 s | −0,7 % | 2,1 % | 170 312 |

El contraste se midió como la desviación estándar de luminancia dentro de un rectángulo fijo de tela lisa por foto, con alfa ≥ 240 siguiendo el umbral de H. Un valor negativo indica que el contraste aumentó. La medida también responde a textura e iluminación local. La revisión lado a lado mostró el mayor suavizado de Nano Banana 2.1 en el torso de IMG-1588 y en los pliegues centrales de SE-0056. La diferencia fue más discreta en la Nike oscura SE-0057 y la espalda estampada IMG-1590.

En las ocho salidas hubo cero cambios en alfa y cero cambios RGB en los píxeles evaluados dentro de las cajas. El cambio medio de cromaticidad RGB normalizada de la tela fue inferior a 0,08 puntos porcentuales por salida. Estas medidas cubren las zonas marcadas y la tela que superó el umbral de alfa. Se ejecutó una sola muestra de cada combinación.

| Modelo | Mediana de API | Costo medio por foto | Costo de las cuatro | Proyección 90 fotos | Proyección 135 fotos |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gemini 3.1 Flash Lite Image | 5,16 s | US$0,0343 | US$0,1371 | US$3,08 | US$4,63 |
| Gemini Nano Banana 2.1 | 11,44 s | US$0,0407 | US$0,1628 | US$3,66 | US$5,49 |

**La tanda costó aproximadamente US$0,2999.** Se aplicaron las tarifas estándar a los tokens de entrada, imagen, texto y razonamiento que reportó Gemini. La mediana mide la llamada a la API y excluye la mezcla local. Las proyecciones cubren guías 1K con un perfil de uso similar, sin detección ni reintentos. El total de facturación queda por conciliar con Google. [Tarifa de Flash Lite Image](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite-image) · [Tarifa de Nano Banana 2.1](https://aistudio.google.com/docs/pricing#gemini-nano-banana-2.1)

## Configuración de ComfyUI

Los dos pesos de difusión quedaron en `ingest/iron-lab/s7/ComfyUI/models/unet/`, fuera del repositorio versionado. Los SHA-256 coinciden con los publicados en los punteros de Hugging Face.

| Archivo | Tamaño | Revisión | SHA-256 |
| --- | ---: | --- | --- |
| `flux1-kontext-dev-Q4_K_M.gguf` | 6 931 817 760 bytes | [QuantStack 2d08302](https://huggingface.co/QuantStack/FLUX.1-Kontext-dev-GGUF/tree/2d08302) | `ebd4e92c44c47f104ad64e4353692f37addf06eb99420c9b459334d871c8b750` |
| `qwen-image-edit-2511-Q2_K.gguf` | 7 736 355 424 bytes | [Unsloth 5283825](https://huggingface.co/unsloth/Qwen-Image-Edit-2511-GGUF/tree/5283825) | `088f48caa6a6a6049f30949579f0fe0a9ec98a95170c3bb5d5c0cd04e6610999` |

Se configuró ComfyUI Portable 0.49.0 con Python 3.13, PyTorch 2.14.1 + CUDA 13.0 y ComfyUI-GGUF en la revisión `6ea2651`. El entorno quedó en `ingest/tools/s7-comfy-0.49.0/` del checkout principal para evitar el límite de longitud de ruta de Windows. El [lanzador local de S7](../ingest/iron-lab/s7/start-comfy-s7.cmd) carga los modelos del worktree, escucha en el puerto 8197 de localhost y activa el modo sin red. [ComfyUI Portable 0.49.0](https://github.com/Comfy-Org/ComfyUI/releases/tag/v0.49.0) · [ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF/tree/6ea2651e7df66d7585f6ffee804b20e92fb38b8a)

FLUX usa CLIP-L, T5-XXL Q4_K_M y el VAE de FLUX. Qwen usa Qwen2.5-VL-7B FP8 y el VAE de Qwen Image. El equipo de la prueba tiene 8 188 MiB de VRAM y 16 069 MiB de RAM visible para Windows.

## Prueba local

Se usan los cuatro JPEG cuadrados de entrada de Gemini, el prompt protegido original y los mismos recortes y cajas para la mezcla H estándar. Las guías locales son de 768 × 768, frente a 1024 × 1024 de Gemini, con 16 pasos Euler, planificador simple y semilla 20261215. FLUX usa guidance 2,5 y CFG 1. Qwen usa CFG 4, shift 3,1, CFGNorm 1 y el método de referencias index_timestep_zero del flujo de Qwen 2511. Los [grafos de ejecución y trazas](../ingest/iron-lab/s7/local-benchmark/) quedan junto a la prueba.

El tiempo mide desde el envío del grafo hasta la salida de la guía local, excluyendo el arranque del servidor. Se muestrean VRAM dedicada con nvidia-smi, RAM física usada por todo el sistema y working set (RAM residente) del proceso ComfyUI con psutil. Los picos son máximos observados, con un intervalo de muestreo aproximado de un segundo. Se ejecuta una imagen a la vez y los modelos se prueban en procesos distintos.

### Tiempo y memoria por foto

| Foto | FLUX tiempo (s) | FLUX VRAM / RAM proceso / RAM sistema (MiB) | Qwen tiempo (s) | Qwen VRAM / RAM proceso / RAM sistema (MiB) |
| --- | ---: | ---: | ---: | ---: |
| SE-0056 | 180,50 | 6 205 / 5 225 / 16 064 | 438,87 | 7 195 / 7 724 / 15 751 |
| SE-0057 | 187,83 | 6 212 / 3 531 / 15 966 | 414,72 | 7 229 / 7 408 / 15 747 |
| IMG-1588 | 270,37 | 6 133 / 3 958 / 16 012 | 407,96 | 7 335 / 7 535 / 15 782 |
| IMG-1590 | 186,12 | 6 149 / 6 322 / 16 040 | 420,64 | 7 222 / 5 795 / 15 927 |

FLUX completó las primeras tres fotos con el perfil lowvram inicial. La cuarta quedó interrumpida tras una pausa prolongada del equipo. Se descartó esa medición y se repitió en un servidor nuevo, activando `--fast-disk` y `--disable-pinned-memory`. Qwen completó las cuatro imágenes con ese segundo perfil, que también se dejó en el lanzador. La mediana mixta de FLUX describe la tanda ejecutada, con dos perfiles de memoria distintos.

El arranque inicial del servidor FLUX tomó 36,5 s y el del reintento 163,5 s. En la sesión inicial, la primera generación duró 180,5 s y las siguientes 187,8 s y 270,4 s. La primera generación de Qwen tardó 438,9 s, más 67,2 s de arranque. Las tres siguientes tuvieron una mediana de 414,7 s. La RAM física del sistema estuvo cerca de su capacidad durante ambas pruebas, especialmente con FLUX. Se conservó el [registro de la corrida interrumpida](../ingest/iron-lab/s7/local-benchmark/IMG-1590.flux-kontext.interrupted.json).

### Comparación de eficiencia

| Modelo | Mediana por guía | VRAM pico (MiB) | RAM proceso pico (MiB) | RAM sistema pico (MiB) | Costo API medio por guía |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gemini Flash Lite Image | 5,16 s | — | — | — | US$0,0343 |
| Gemini Nano Banana 2.1 | 11,44 s | — | — | — | US$0,0407 |
| FLUX Kontext Q4_K_M | 186,97 s | 6 212 | 6 322 | 16 064 | US$0 |
| Qwen Image Edit 2511 Q2_K | 417,68 s | 7 335 | 7 724 | 15 927 | US$0 |

Las guías locales completadas sumaron 13,75 min para FLUX y 28,04 min para Qwen. Con las medianas observadas y ejecución secuencial, el lote de 90 fotos tomaría cerca de 4,7 h en FLUX o 10,4 h en Qwen. Para 135 fotos, cerca de 7,0 h y 15,7 h, respectivamente. El costo eléctrico queda sin medir.

### Calidad con H estándar

| Foto | Flash Lite | Nano Banana 2.1 | FLUX Kontext Q4 | Qwen Edit 2511 Q2 |
| --- | ---: | ---: | ---: | ---: |
| SE-0056 | −0,4 % | 15,8 % | 3,3 % | **35,4 %** |
| SE-0057 | −2,2 % | **7,1 %** | 1,6 % | 5,9 % |
| IMG-1588 | −4,0 % | **27,4 %** | −3,6 % | 18,7 % |
| IMG-1590 | −0,7 % | 2,1 % | −0,8 % | **2,7 %** |

Los valores son la reducción de contraste de luminancia medida en la misma región de tela por foto que se usó para Gemini. Un contraste menor es una señal de suavizado y también puede reflejar cambios de iluminación.

Qwen produjo el mejor suavizado de la Adidas blanca. Nano Banana 2.1 obtuvo una reducción de contraste ligeramente mayor en la Nike oscura y atenuó más los pliegues de la camiseta roja. Ambos quedaron próximos en la espalda estampada. FLUX dio resultados visualmente parecidos al recorte, con poco planchado efectivo en esta configuración.

En las 16 rendiciones hubo cero cambios de alfa y cero cambios RGB en los píxeles evaluados dentro de las cajas. El cambio medio de cromaticidad permaneció por debajo de 0,08 puntos porcentuales por rendición. En una guía cruda de Qwen se observaron alteraciones del texto del logo North Face de IMG-1588; la mezcla H preservó la zona marcada en la foto original.

*(Conclusión provisional con 4 fotos; ver «Segunda ronda» más abajo, que la matiza.)*

## Segunda ronda · 7 fotos nuevas con la Batch API de Gemini

19 de diciembre de 2026. Fotos: IMG-1635 (morada, nombre y número), IMG-1655 (roja jaspeada), IMG-1623 (gris jaspeada), IMG-1579 (manga larga blanca), IMG-1639 (azul oscuro con lobo), IMG-1600 (azul oscuro, nombre y número) e IMG-1675 (negra con logos rosa). Se usaron las cajas que el detector ya había guardado en la tanda 02 (sin llamadas nuevas al detector), el mismo prompt protegido y la misma mezcla H estándar.

**Gemini Batch API.** Un solo lote con las 7 fotos a `gemini-nano-banana-2.1`, 1K, por `models/gemini-nano-banana-2.1:batchGenerateContent` con solicitudes en línea. La Batch API solo admite `generateContent`, no la Interactions API que usa hoy `gemini.ts`; integrarla exige otro camino de código (`responseModalities: ["IMAGE"]`, `imageConfig`). Resultado: 7/7 correctas, estado final alcanzado a los **278 s** del envío (la documentación solo promete 24 h como objetivo; no es una garantía). Costo calculado con la tarifa batch publicada (entrada US$0,75, texto US$3,75 e imagen US$15 por millón de tokens; la mitad de la estándar, según la página de precios, sin confirmar contra factura): **US$0,0202 por foto en promedio** (US$0,019–0,021), US$0,141 las siete. Proyección: ~US$1,82 para 90 fotos y ~US$2,73 para 135, sin detección. La respuesta del lote trae `serviceTier: "standard"` en el uso, pero **la factura de Google lo confirmó el 19 de diciembre de 2026**: el SKU facturado es «Generate content output token count gemini nano banana 2.1 image batch», con 7 840 tokens de imagen (7 fotos × 1 120) y S/0,41 (~US$0,12 al cambio aproximado de S/3,5), que coincide con la tarifa batch de US$15 por millón de tokens de imagen.

**Qwen local** (misma configuración: 768 px, 16 pasos, `--disk-offload`): 263,6–279,9 s por foto, mediana **272,6 s**, VRAM pico 7 185–7 516 MiB y RAM del sistema siempre cerca de 16 GB. Es bastante más rápido que en la primera ronda (417,7 s de mediana): la diferencia se atribuye a menos carga en el equipo, no al modelo, así que la latencia local depende de lo que haya abierto. Proyección: ~6,8 h para 90 fotos y ~10,2 h para 135.

| Foto | Nano Banana 2.1 (batch) | Qwen Q2 local |
| --- | ---: | ---: |
| IMG-1635 | 25,7 % | 26,9 % |
| IMG-1655 | 3,1 % | 4,0 % |
| IMG-1623 | 4,8 % | **9,8 %** |
| IMG-1579 | 8,6 % | 10,6 % |
| IMG-1639 | **9,7 %** | 6,9 % |
| IMG-1600 | 2,9 % | 3,1 % |
| IMG-1675 | 4,4 % | **9,0 %** |

Reducción de contraste de luminancia (misma métrica que arriba). Cajas protegidas y alfa: **0 cambios** en las 14 salidas; cambio medio de cromaticidad menor de 0,09 puntos porcentuales. Como antes, eso lo garantiza H y no es mérito del modelo.

### Veredicto con las 11 fotos

- Promedio de reducción de contraste: Nano Banana 2.1 **10,1 %**, Qwen **12,1 %**. Qwen supera a Nano Banana en 8 de 11 fotos, pero en 6 la diferencia es menor de ~2 puntos, que no distinguimos del ruido de una sola semilla. La ventaja clara de Qwen está en 3 fotos (SE-0056, IMG-1623, IMG-1675); la de Nano Banana en 2 (IMG-1588, IMG-1639).
- **En calidad de planchado quedan prácticamente empatados** con esta métrica. La conclusión de la primera ronda («Qwen es mejor») se sostenía por SE-0056; con más fotos no se sostiene como ventaja general.
- Revisión visual lado a lado de las 7 nuevas: las diferencias entre los dos son sutiles. Un punto a vigilar: en IMG-1579 (blanca) la salida de Qwen se ve algo más cálida (crema) a simple vista, aunque la cromaticidad medida casi no cambia; conviene mirarla ampliada antes de decidir.
- Lo que sí los separa es **la operación**: Nano Banana 2.1 en batch cuesta ~US$0,02 por foto y no ocupa la laptop; Qwen local cuesta US$0 de API, pero ocupa la laptop entre 7 h y 10 h por lote. Ahorro de usar Qwen en vez de batch: unos US$1,8–2,7 por lote.

## Limitaciones de este estudio

- Una semilla y una muestra por combinación; 11 fotos en total.
- La métrica es un único rectángulo de tela lisa por foto y responde también a cambios de luz; no sustituye una calificación visual por fotos reservadas.
- Local y API no son comparables en resolución (768 px frente a 1K) y Qwen va cuantizado a Q2.
- Las cajas de protección son manuales (SE-0056/0057) o cacheadas de una corrida anterior; no se midió el detector de producción ni su costo, que sigue siendo una llamada a Gemini también en la vía local.
- Costos Gemini calculados con tarifas publicadas y tokens reportados; pendiente conciliar con la factura.
- No se probaron proveedores no-foundation (fal.ai, Replicate, Bria, Photoroom), ni nube con GPU propia (Modal, RunPod, AWS). Esas dos vías del encargo original siguen sin medir; solo se reunieron precios de agregadores, sin verificar.

## Conclusión de S7

1. **Tiempo real, producto unitario:** Nano Banana 2.1 síncrono (~11 s, ~US$0,04 por guía a 1K). Flash Lite Image no sirve como respaldo: casi no plancha. Respaldo recomendado: publicar sin planchar y dejar la foto en cola para el lote.
2. **Lote con la Batch API de Gemini** (por defecto para catálogos): Nano Banana 2.1 en batch, ~US$0,02 por foto, minutos en esta prueba. Es la mejor relación calidad, costo y tiempo; requiere un camino de código nuevo con `generateContent`.
3. **Lote local con Qwen Q2:** opción válida si se quiere costo de API cero y se puede dejar la laptop dedicada toda una noche; no mejora el resultado de forma consistente. Úsalo como alternativa, no como primera opción.
### Decisiones del dueño (19 de diciembre de 2026)

- **Nano Banana 2.1 es el modelo principal**, tanto en tiempo real como en lote. No se probarán fal.ai, Replicate ni otros proveedores.
- **Qwen local es opcional**, solo para reprocesar cuando la primera guía no se acepta, y solo si se detecta GPU local. Sin GPU, el selector debe mostrar un error claro («no hay tarjeta gráfica disponible») en vez de fallar en silencio.
- **Selector de dos ejes:** modelo (Nano Banana 2.1 / Qwen) y fuerza del planchado (H / H+). En el código, H+ corresponde al preset `strong` de `tuning.ts`, que solo cambia la mezcla sobre la guía ya generada; no es otro prompt. Por eso un reproceso con H+ no necesita volver a llamar a ningún modelo si la guía se guardó (hoy solo el laboratorio la guarda; lo hará S6). Cambiar de modelo o de prompt sí genera una guía nueva.
- **Presupuesto:** solo las fotos frontal y trasera se planchan (nunca detalle ni etiqueta). Las 135 fotos del lote ya incluyen las tres vistas de ~45 prendas, así que se planchan ~90, sin multiplicar de nuevo. En lote con Nano Banana 2.1: ~US$1,8 a ~US$2,7 si se aceptan a la primera, y alrededor de US$3 a US$3,5 con un 30 % de reintentos (cada reintento cuesta una guía nueva). Muy por debajo de US$10; la detección de cajas va aparte.
- **Última prueba pendiente:** Qwen en una GPU en la nube, para ver si sin el límite de 8 GB de VRAM y 16 GB de RAM de la laptop mejora el resultado (más resolución, menos cuantización) y a qué costo por foto.

4. Antes de cambiar nada en producción: validar con fotos reservadas y calificación visual, conciliar facturación y probar las vías de proveedores y de nube que faltan.

## Integración mínima

Para una segunda validación, mantener H estándar y ofrecer el candidato como parámetro del laboratorio detrás de la interfaz actual. Flash Lite Image solo admite 1K, así que la resolución de la guía debe formar parte de la configuración del modelo y del registro de la corrida. Medir aceptación visual en fotos reservadas y estimar el costo por foto aprobada antes de considerar un cambio del modelo predeterminado. [Capacidades de Flash Lite Image](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite-image)

## Tercera ronda · GPU de nube (RunPod A40)

19 de diciembre de 2026. Se completaron las 22 guías de las mismas 11 fotos con Qwen-Image-Edit-2511 BF16 y FLUX.2 Klein 4B destilado. GPU NVIDIA A40 de 48 GB, tarifa de GPU y disco de US$0,611/h. ComfyUI 0.48.0. Se reutilizaron las entradas JPEG de 1280 px, el prompt protegido, la semilla 20261215, los recortes, las cajas y la mezcla H estándar.

Qwen usa difusión BF16, el mismo codificador Qwen2.5-VL-7B FP8 de la prueba local, VAE de Qwen, Euler/simple, CFG 4, shift 3,1, CFGNorm 1, 16 pasos y referencias index_timestep_zero. FLUX usa sus pesos de difusión de 4B, codificador Qwen3-4B, VAE de FLUX.2 y la plantilla de edición destilada de ComfyUI con referencia positiva y negativa, Euler, Flux2Scheduler, CFG 1 y 4 pasos. Ambas guías son de 1024 × 1024. El benchmark y sus grafos se conservan en scripts/lab/s7/bench-cloud.py e ingest/iron-lab/s7/results/, respectivamente.

[Comparativa interactiva con ampliaciones](../ingest/iron-lab/s7/results/comparativa.html) · [Hoja de las 11 fotos](../ingest/iron-lab/s7/results/comparativa-nube.jpg) · [Métricas](../ingest/iron-lab/s7/results/metrics.json)

| Foto | Nano Banana 2.1 | Qwen Q2 local | Qwen BF16 A40 | Tiempo BF16 | Costo BF16 (US$) | FLUX.2 Klein 4B A40 | Tiempo Klein | Costo Klein (US$) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SE-0056 | 15,8 % | 35,4 % | 35,7 % | 85,98 s | 0,0146 | −2,3 % | 14,45 s | 0,0025 |
| SE-0057 | 7,1 % | 5,9 % | 3,0 % | 71,26 s | 0,0121 | −27,1 % | 7,31 s | 0,0012 |
| IMG-1588 | 27,4 % | 18,7 % | 29,5 % | 70,13 s | 0,0119 | −15,1 % | 7,07 s | 0,0012 |
| IMG-1590 | 2,1 % | 2,7 % | 0,9 % | 68,53 s | 0,0116 | −27,1 % | 6,55 s | 0,0011 |
| IMG-1635 | 25,7 % | 26,9 % | 13,8 % | 70,95 s | 0,0120 | −3,9 % | 6,86 s | 0,0012 |
| IMG-1655 | 3,1 % | 4,0 % | 3,7 % | 70,97 s | 0,0120 | −6,6 % | 6,57 s | 0,0011 |
| IMG-1623 | 4,8 % | 9,8 % | 7,7 % | 68,65 s | 0,0117 | −4,4 % | 7,36 s | 0,0012 |
| IMG-1579 | 8,6 % | 10,6 % | −6,3 % | 68,61 s | 0,0116 | −122,7 % | 6,85 s | 0,0012 |
| IMG-1639 | 9,7 % | 6,9 % | 5,7 % | 70,71 s | 0,0120 | −19,2 % | 6,72 s | 0,0011 |
| IMG-1600 | 2,9 % | 3,1 % | −2,9 % | 69,64 s | 0,0118 | −30,7 % | 6,46 s | 0,0011 |
| IMG-1675 | 4,4 % | 9,0 % | 6,6 % | 68,65 s | 0,0117 | −12,1 % | 6,82 s | 0,0012 |
| **Promedio** | **10,1 %** | **12,1 %** | **8,9 %** | 71,28 s | 0,0121 | **−24,6 %** | 7,55 s | 0,0013 |

El porcentaje es la reducción de la desviación estándar de luminancia en el rectángulo de tela de cada foto. En las 22 salidas, cero cambios de alfa y cero cambios RGB en los píxeles evaluados dentro de las cajas. Cambio medio de cromaticidad por salida inferior a 0,09 puntos porcentuales. La revisión visual confirma buen planchado de Qwen BF16 en SE-0056 e IMG-1588. En IMG-1635 e IMG-1579, Q2 y Nano Banana suavizaron mejor. Klein acentuó pliegues y produjo zonas oscuras semejantes a manchas, especialmente en SE-0056, IMG-1588, IMG-1655 e IMG-1579, aun con H. Se descarta para este uso.

| Modelo | Mediana por guía | Costo medio por guía | Proyección 90 fotos | Proyección 135 fotos |
| --- | ---: | ---: | ---: | ---: |
| Qwen Q2 local | 277,71 s | US$0 (API) | ~6,94 h | ~10,41 h |
| Qwen BF16 A40 | 70,13 s | US$0,0121 | US$1,09 (~1,75 h) | US$1,63 (~2,63 h) |
| FLUX.2 Klein 4B A40 | 6,85 s | US$0,0013 | US$0,12 (~10,3 min) | US$0,17 (~15,4 min) |
| Nano Banana 2.1 batch | 278 s por las 7 fotos de la tanda | US$0,0202 | US$1,82 | US$2,73 |

Tiempos de nube medidos desde el envío a ComfyUI hasta la descarga de la guía, incluido el primer arranque de pesos y la latencia de red. Los costos por guía y proyecciones se calculan a partir del tiempo medido y la tarifa del pod, sin incluir la descarga de modelos, tiempo ocioso, preparación de entradas ni detección. Total de generación: 784,07 s (US$0,1331) de Qwen y 83,02 s (US$0,0141) de Klein, US$0,1472. El saldo inicial recargado de RunPod fue US$10 y el saldo al detener el pod fue US$9,42. Consumo de cuenta observado: US$0,58, incluida la preparación y la espera, dentro del tope de US$2. Billing indica que el desglose lleva una hora de retraso. El pod quedó detenido a US$0,000/h, sin volumen persistente, con las 22 guías descargadas. La eliminación definitiva requería autorización adicional y no se ejecutó.

**Veredicto final de nube.** Qwen BF16 superó a Q2 en 2 de 11 fotos y a Nano Banana 2.1 en 5 de 11, con 3,2 puntos menos de reducción media que Q2 y 1,3 menos que Nano Banana. La A40 fue unas cuatro veces más rápida que la laptop por guía, pero BF16 a 1K no ofrece una mejora consistente de planchado que justifique desplegar y administrar un pod como flujo habitual. La cuantización y la resolución cambiaron simultáneamente, de modo que la prueba compara dos configuraciones reales y quedan por aislar los efectos de la precisión de pesos. Mantener Nano Banana 2.1 como modelo principal síncrono y batch, con Qwen Q2 local como opción de reproceso. El modo H+ sigue siendo un ajuste de mezcla independiente del modelo. Cerrar la comparación de nube con estas configuraciones.

## Selector de modelo y fuerza (implementado)

- **Modelo** (`src/lib/retouch/models.ts`): `nano-banana-2.1` (por defecto) o `qwen-local`. **Fuerza**: H (`standard`) o H+ (`strong`), sin cambios en `tuning.ts`. `POST /api/admin/retouch` acepta `model` adem�s de `strength`; sin `model` se comporta como siempre.
- **Qwen local** (`src/lib/retouch/comfyLocal.ts`): solo la gu�a sale de la GPU, con el flujo medido en S7 (Q2_K, 768 px, 16 pasos). Las cajas protegidas siguen saliendo del detector de Gemini y la mezcla H es la misma.
- **Disponibilidad:** `GET /api/admin/retouch/models` informa qu� modelos puede correr el servidor. Qwen solo est� disponible si ComfyUI responde en este equipo (`COMFYUI_URL`, por defecto `http://127.0.0.1:8188`; solo se aceptan `127.0.0.1` y `localhost`), reporta una GPU CUDA y tiene `qwen-image-edit-2511-Q2_K.gguf`. En un servidor sin GPU (Vercel) aparece desactivado con el motivo, y si se fuerza por la API devuelve 503 antes de contar el intento.
- **Uso local:** arranca ComfyUI con `ingest/iron-lab/s7/start-comfy-s7.cmd` (puerto 8197) y define `COMFYUI_URL=http://127.0.0.1:8197`. Cada reintento con Qwen usa una semilla distinta.
- **Interfaz:** un selector �Modelo� sobre el bot�n de planchar en la comparaci�n de fotos y en la tanda. El bot�n H+ sigue igual. Cambiar la fuerza sobre una gu�a ya guardada no cuesta nada, pero la app todav�a no guarda la gu�a (lo har� S6); hasta entonces cada intento genera una gu�a nueva.
- **Pendiente:** el lote con la Batch API de Gemini no est� conectado a la app (usa `generateContent`, no la Interactions API).
