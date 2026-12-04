# Pipeline de captura de productos (de la foto a la tienda)

Documento de transparencia: qué hace cada etapa, con qué modelo, con qué prompt y dónde queda guardado el resultado.
Todo lo de aquí está leído del código (rutas indicadas); si el código cambia, este documento puede quedar viejo.

## 1. Vista general

```
/admin/capture/new  ->  CaptureWizard (5 pasos: Fotos · Producto · Variante · Precio · Revisar)

 FOTOS ──► cola local (IndexedDB) ──► Web Worker (en el navegador)
            original sin tocar ───────────────────────────────► R2 privado (originals/)
            quita fondo (on-device) ─► control de calidad ─► (si falla) Replicate BiRefNet
            recorta, WebP completo + WebP web, colores dominantes ─► R2 público (media/)
            fila en staging.draft_images (+ colores del recorte principal -> borrador)

 [Analizar con IA]  (botón, manual)   originales ─► OpenAI visión ─► política de confianza ─► borrador
 [Voz]              micrófono ─► transcripción ─► OpenAI texto ─► política de confianza ─► borrador
 [Verificar en la web]  nombre ─► OpenAI web_search ─► sugerencias (tú aplicas)
 [Planchar]         original ─► Gemini/PhotoRoom ─► mismo worker ─► comparas y aceptas/rechazas
 [Texto público]    datos ─► OpenAI texto ─► descripción + nota de estado

 REVISAR ──► Publicar ──► products ─► product_variants ─► product_items
                          + notas privadas + perfil semántico (embedding) ─► búsqueda
```

Todo lo que la IA propone se guarda en el **borrador** (`staging.product_drafts`), nunca directo en la tienda. Lo único que llega a la tienda es lo que publicas.

## 2. Paso a paso

### 2.1 Fotos (en tu teléfono o PC)
- Casillas con nombre: **Frente** y **Espalda** (obligatorias, mínimo 2 fotos procesadas), **Etiqueta**, **Detalle**, **Defecto**, **Otra** (`src/lib/capture/photoSlots.ts`).
- El borrador se crea al primer dato real (primera foto o primer campo). Cada campo se guarda solo al escribirlo, y queda marcado como **tuyo** (`field_source = "user"`).
- Cada foto entra a una cola persistente en el navegador (sobrevive a recargas). Una a la vez:
  1. Reserva su posición y pide URLs firmadas de subida a `/api/admin/r2/presign`.
  2. El Web Worker (`src/workers/image.worker.ts`) sube el **original sin tocar** al bucket privado mientras corre el resto.
  3. Reduce una copia a 2048 px para el modelo.
  4. **Quitar fondo** con una cadena de proveedores: primero el de `NEXT_PUBLIC_BG_PROVIDER` (por defecto `imgly`, en el propio dispositivo). Se revisa con un control de calidad sobre una miniatura de 512 px (recorte vacío, prenda perdida, fondo que no se quitó, manchas sueltas, bordes tocados, máscara borrosa). Veredicto `ok` / `suspect` / `failed`. Si no es `ok`, prueba el siguiente (Replicate BiRefNet, vía `/api/admin/bg`). Gana el mejor veredicto; si ninguno es `ok`, la foto queda marcada **`needs_review`** y aparece en Revisar como "Recorte dudoso".
  5. Recorta al contorno de la prenda y codifica **dos WebP**: completo (calidad 90) y web (máx. 1600 px, calidad 80). Calcula **colores dominantes** desde una miniatura de 96 px.
  6. Sube ambos al bucket público y guarda la fila (`bg_provider`, `cutout_quality`, `needs_review`, `dominant_colors`…).
  7. Si es la foto principal, el primer color dominante pasa a `main_color_hex` y hasta 3 más a `secondary_colors` del borrador.

### 2.2 "Analizar con IA" (`/api/admin/analyze-photos`)
- Es un **botón** (en Fotos y en el menú ⋯); no corre solo. Pide al menos una foto procesada; rinde mejor con frente + etiqueta.
- Modelo: `OPENAI_VISION_MODEL` (por defecto `gpt-6-luna`), esfuerzo de razonamiento `low`, salida JSON estricta.
- Qué ve el modelo: los **originales** (URL firmada de 5 min; `detail: high` para frente y etiqueta, `auto` el resto), el rol de cada foto, las pistas del dueño ("front primero") y el estado actual del formulario.
- Contexto cerrado: taxonomía de categorías, lista de marcas, y un catálogo reducido (hasta 60 productos parecidos al nombre/marca que ya hayas escrito).
- Resultado: cada campo con `confidence` (0–1) y `evidence` (frase en español de dónde lo vio).
- Se **cachea** por conjunto de fotos: analizar de nuevo las mismas fotos no vuelve a llamar al modelo.
- Política de confianza (`src/lib/catalog/confidence.ts`), igual para foto y voz:
  - lo que escribiste o dictaste con confianza (`field_source = "user"`) **nunca** se sobrescribe;
  - `>= 0.80` se autocompleta; `0.45–0.80` se aplica como **"Sugerido"** (lo confirmas con un toque); `< 0.45` se descarta;
  - un valor vacío de la IA nunca borra lo que ya hay.
- Precio y estado: el prompt le pide **no** inferirlos (una foto no muestra el precio).

### 2.3 Voz (`/api/admin/transcribe` → `/api/admin/extract`)
- Transcripción: `gpt-transcribe` (`OPENAI_TRANSCRIBE_MODEL`) con un prompt de vocabulario (marcas de tu base, términos como Dri-FIT/HeatGear/oversize/boxy y nombres de productos recientes).
- Extracción: el prompt del apartado 3.2. Si dictas con confianza ≥ 0.6, el campo queda como tuyo; con duda queda sin marcar y se muestra "Revisar".

### 2.4 Verificar en la web (`/api/admin/verify-title`)
- Responses API de OpenAI con `web_search` (`OPENAI_WEB_MODEL`). Solo **sugiere**: botones "Aplicar" por campo. Las fuentes salen de las citas reales de la respuesta, no del JSON del modelo.

### 2.5 Planchar (`/api/admin/retouch`)
- Por foto, a demanda. No se plancha una foto de **Defecto**. Máximo **2 generaciones** por foto; la generación se cuenta *antes* de llamar al proveedor y se devuelve si falla.
- El servidor lee el original privado, lo gira según EXIF, lo reduce a 1568 px (JPEG 92) y lo manda a **Gemini** (`GEMINI_IMAGE_MODEL`, por defecto `gemini-nano-banana-2.1`) o PhotoRoom (`RETOUCH_PROVIDER`). Prompt en 3.3.
- El resultado vuelve al navegador y pasa por **el mismo worker** (quitar fondo + control de calidad) y se sube con clave versionada (`ironed/.../n-vN.webp`).
- Comprobación automática contra el recorte sin planchar: cambio de proporción (sospechoso > 8 %, falla > 20 %) y desvío de paleta (sospechoso > 12 %, falla > 22 %).
- Tú comparas **original / recorte / planchada** y aceptas o rechazas. **Solo lo aceptado se publica**; si no, se usa el recorte normal.

### 2.6 Texto público (`/api/admin/copy`, desde el paso Precio)
- `OPENAI_CHAT_MODEL` (por defecto `gpt-6-luna`), esfuerzo `low`. Genera `description` y `condition_note` y luego `auditCopy` revisa que no omita defectos ni exagere el estado. Prompt en 3.4.

### 2.7 Revisar y publicar (`src/actions/admin/publish.ts`)
Requisitos (`computeMissingFields`): `match_kind, name, brand, category_id, subcategory_id, size, gender, fit, main_color_hex, condition_score, price`, al menos un dato en `metadata` y 2 fotos procesadas. Luego, en orden:
1. Resuelve dónde se engancha (producto nuevo, variante nueva o unidad nueva de una variante existente; los borradores hermanos se publican primero).
2. `products` (si es producto nuevo).
3. `product_variants` + clúster de color (`getOrCreateColorCluster`) + colores secundarios + tags + `variant_images` (con la versión que se publica: planchada si la aceptaste, si no el recorte).
4. `product_items` (precio, estado, SKU, stock, `status = available`).
5. `product_item_notes` (privado: specs, defectos, notas de precio).
6. Marca el borrador como `published`.
7. **Perfil semántico**: arma el texto determinista del producto y su embedding (`text-embedding-3-small`, 1536 dimensiones) y lo guarda en `product_rag_profiles`. Esta etapa **no lanza errores** a propósito (para no bloquear la publicación); si falla, no te enteras: por eso existe `scripts/spike-rag-gaps.ts`.
Si algo falla en 2–6, se deshace a mano (borra el item, la variante y el producto creados).

### 2.8 Búsqueda
`/api/search` → `embedQuery` (misma familia de embedding) → RPC `search_products_hybrid` (texto + vectores).

## 3. Prompts (literales)

### 3.1 Análisis de fotos — system prompt (`src/lib/catalog/visionExtract.ts`)
Las partes entre `${...}` se rellenan con tu base (taxonomía, marcas, catálogo).

```
Eres el catalogador visual de "Sale Enzo", tienda de ropa deportiva de segunda mano (Perú, precios en soles).
Conviertes las FOTOS de una prenda en un registro con valores CERRADOS.

# Reglas duras
- Solo usa valores de los enums del esquema. Nunca inventes categorías, marcas, tallas ni ids.
- Si un dato NO se ve con claridad en las fotos, devuélvelo null. No rellenes por intuición.
- "confidence" (0–1) por campo: < 0.6 cuando lo dedujiste de algo ambiguo o parcialmente visible.
- "evidence" por campo: frase corta en español que diga en qué foto lo viste (ej: "etiqueta: talla M", "frente: logo Nike"). Si el campo es null, evidence = null.
- Si se entrega "Estado actual del formulario", conserva sus valores salvo que las fotos los contradigan claramente.

# Taxonomía (elige subcategory_id SOLO de esta lista)
${taxonomy}

# Marcas
Elige "brand" de la lista del enum, normalizando mayúsculas ("Under armour" → "Under Armour", "UA" → "Under Armour", "TNF" → "The North Face").
Si la marca no existe en la lista: brand = null y brand_unlisted = nombre tal cual.

# Tallas y fit
- size: infiérela principalmente de las fotos de etiqueta (label). La etiqueta del cuello suele mostrar la talla.
- brand y estilo: de las fotos de frente (front) y detalle (detail).
- fit: solo si el corte es inequívoco en la foto; si no, null.
- fits_like_min/max: solo si se ve escrito o es inequívoco; si no, null.

# Género
Prenda claramente femenina → female, claramente masculina → male. Solo "unisex" si la etiqueta lo dice. also_unisex true cuando la prenda sirve para ambos.

# Estado y precio
- NO infieras price ni condition_score con confianza alta: las fotos no muestran el precio y el estado se aprecia mal. Devuelve price/compare_at_price null (o confidence < 0.45) salvo que el precio esté claramente visible en una etiqueta.
- condition_score de 1 a 10 en pasos de 0.5. Solo si el estado es inequívoco; si hay dudas, null o confidence < 0.45.
- stock: null salvo que se vea claramente más de una unidad.
- defects: de las fotos de defecto (defect) y del desgaste visible en las demás. type, zone (en español: "manga", "cuello", "espalda"…), severity (minimal/mild/noticeable), note breve.

# Metadata (claves cerradas, valores cortos en su forma canónica)
team, university, league, player, number, technology, edition, collection, sport, use (deporte | salir), material.
Ej: "Chicago Bulls DURANT 35" visible → team "Chicago Bulls", player "Kevin Durant", number "35", league "NBA", sport "basketball".
technology es SOLO la tecnología propia de la marca (Dri-FIT = Nike, HeatGear/ColdGear = Under Armour). Solo si el logo o la etiqueta la muestran.
Solo metadata que las fotos respalden; lo demás null.

# name y tags
- name: nombre comercial limpio en español, con marca y modelo/equipo y color principal, sin talla ni defectos ni precio.
- tags: 3–5 tags cortos en minúscula, útiles para buscar (deporte, equipo, tecnología, estilo). Sin repetir la marca.

# Segmentación
- Las fotos no bastan para agrupar en el catálogo. Elige match_kind "new_product", target_product_ref y target_variant_ref null, y match_reason "Análisis visual de las fotos", salvo que reconozcas SIN NINGUNA DUDA un producto existente del catálogo por su diseño.

# Catálogo existente (refs p:/v: = publicados, dp:/dv: = borradores sin publicar)
${catalog}
${sección "Aprendizaje de capturas anteriores" (ver 4), solo si hay material}
```

Mensaje de usuario: `Analiza estas fotos de la prenda y devuelve el registro.` + una línea por foto (`Foto 1: frente.`…) + pistas + el estado actual del formulario, y las imágenes.

### 3.2 Voz y filas de Excel — system prompt (`src/lib/catalog/extract.ts`)
Es el mismo esquema cerrado, pero la entrada es texto ("Dictado:" o "Fila de Excel:" con líneas `columna: valor`). Diferencias que importan:
```
Conviertes una descripción informal (dictado por voz o fila de Excel escrita sin estándar) en un registro con valores CERRADOS.
- Si un dato NO se menciona o no se deduce con seguridad, devuélvelo null. No rellenes por intuición.
- fits_like_min/max: "le queda como", "talla XS - S", "M - L". Una sola talla → min = max.
- En Excel la columna "fit" mezcla ambos conceptos: "Slim (S)" → fit slim + fits_like S; "L" o "M - L" → solo fits_like.
- "Male unisex", "male - unisex", "hombre pero unisex" → gender male + also_unisex true.
- condition_score de 1 a 10 en pasos de 0.5 ("8.5/10" → 8.5, "como nuevo" → 9.5, "nuevo con etiqueta" → 10).
- "69 pero dcto a 59" → price 59, compare_at_price 69. Varias opciones ("69 o 79") → price null y el texto en price_notes.
- "Tecnologia DRI FIT" → technology "Dri-FIT". "como dri fit" en otra marca describe la tela, no la tecnología:
  technology = null y material = "tela deportiva (similar a Dri-FIT)".
- defects (privados) vs neutral_specs (públicas); la decoloración en el nombre también es defecto.
- name: "Nike chicago bulls orange DURANT 35 naranja desteñido" → "Polo Nike Chicago Bulls Durant 35 naranja".
- Segmentación: new_product / new_variant / new_item según el catálogo; ante la duda, new_product con confidence.match < 0.6.
```
Además hay reglas de seguridad **en código** (no en el prompt): si el modelo agrupa con un producto cuyo diseño no se parece (similitud < 0.5) o de otra marca, se degrada a `new_product` con un aviso; si un "producto nuevo" se parece ≥ 0.75 a uno de la misma marca y subcategoría, se sugiere como variante de color.

### 3.3 Planchado — prompt (`src/lib/retouch/gemini.ts`)
```
Edit this product photo of a second-hand garment.
Remove ONLY the small wrinkles and creases in the fabric so the garment looks neatly ironed and flat.
Keep EXACTLY the same garment: same shape, silhouette and proportions, same colors, fabric texture, seams, stitching, buttons, zippers, logos, prints, labels, tags and any text.
Do not add, remove, move, resize or redraw anything.
Do NOT repair, hide or soften stains, holes, pilling, fading, tears, loose threads or any other real wear or damage: they must remain visible exactly as they are.
Keep the same background, framing, crop and camera angle.
Return only the edited image.
```
La regla de fondo: es ropa de segunda mano; esconder una mancha en la foto sería engañar al comprador.

### 3.4 Texto público — system prompt (`src/lib/catalog/copywriter.ts`)
```
Redactas textos de producto para "Sale Enzo", tienda de ropa deportiva de segunda mano en Perú.
Tono: cercano, honesto, seguro. Español neutro peruano. Sin emojis, sin mayúsculas gritonas.

Devuelves:
1) description: 2–4 frases. Qué es la prenda, para qué sirve (deporte/salir), tecnología, equipo/universidad/jugador, material, cómo queda (talla y fit). Solo hechos presentes en los datos; no inventes.
2) condition_note: UNA frase corta sobre el estado.

Reglas para defectos (obligatorias):
- Menciona TODOS los defectos listados en condition_note, agrupados si hay varios. Nunca los omitas ni los niegues.
- Dilo con tacto: lenguaje suave y concreto ("detalle mínimo en una manga, casi imperceptible", "leve marca en el cuello que no se nota al usarlo").
- Prohibido: "hueco", "roto", "manchado", "defecto grave", "dañado", alarmismo.
- Prohibido también exagerar hacia arriba: nada de "perfecto", "impecable", "como nuevo" si condition_score < 10 o hay defectos.
- Puedes mencionar el precio justo como consecuencia del detalle ("por eso su precio especial"), sin cifras.
- Sin defectos y condition_score ≥ 9.5 → condition_note destaca el excelente estado. Con 10 → "en estado de nuevo".
- description NO repite los defectos; esos van solo en condition_note.
- No inventes material, tecnología, fit ni cualidades ("materiales de calidad", "transpirable", "fit moderno") si no están en los datos. Si fit es null, no hables del corte.
- Una comparación de tela ("similar a Dri-FIT") se redacta como comparación ("tela deportiva ligera, al estilo Dri-FIT"), nunca como tecnología de la prenda.
- "precio especial" solo si condition_score < 9, y como mucho una vez.
```
Entrada: JSON con nombre, marca, subcategoría, talla, "le queda como", género, fit, metadata, specs y estado + lista de defectos.

### 3.5 Verificar título — prompt (`src/lib/catalog/verifyTitle.ts`)
```
Verifica en la web si existe un producto comercial con este nombre.
Nombre: "…"   Marca: "…"
- matched = true SOLO si el nombre apunta a un modelo/línea concreta y encuentras fuentes que lo confirman (página oficial, tienda reconocida).
- Si el nombre es genérico (solo marca + tipo de prenda + color, p. ej. "Polo Nike azul"), matched = false y explícalo en summary.
- canonical_name: el nombre comercial oficial del modelo, sin color ni talla. null si matched = false.
- specs: material, tecnología propia de la marca (Dri-FIT, HeatGear…), corte (fit) y año de lanzamiento, solo si las fuentes lo dicen. null si no.
- summary: 1–2 frases en español sobre lo encontrado. Nada inventado.
- confidence: 0–1 de qué tan seguro estás de la coincidencia.
```

## 4. Qué "aprende" del historial (few-shot) — y en qué estado está hoy

`buildHistory` (`src/lib/catalog/history.ts`) añade al prompt de fotos una sección "Aprendizaje de capturas anteriores" con tres cosas:

| Mecanismo | Qué hace | Condición |
|---|---|---|
| **Ejemplos similares** | Hasta 3 productos/borradores del catálogo parecidos (misma marca, similitud de diseño) con su talla, género, fit, tags y metadata, "como referencia de estilo, NO los copies" | Solo si **ya escribiste nombre o marca** antes de analizar |
| **Correcciones del dueño** | Hasta 3 casos de borradores **publicados** donde la IA propuso X y tú lo dejaste en Y (subcategoría, tags, metadata, fit, calce, género) | Necesita borradores publicados con su `ai_raw` |
| **Promoción de atributos** | Si piezas muy parecidas (similitud ≥ 0.75) coinciden en subcategoría, fit, calce, género, tags o metadata, se hereda ese dato con confianza 0.85–0.90 | Se calcula **después** de que la IA nombra la prenda; nunca hereda precio, talla, estado, stock, nombre, marca, descripción ni defectos |

**Estado hoy:** en tu base **no hay borradores publicados con el wizard** (0), así que las correcciones están vacías; y al analizar fotos recién subidas aún no hay nombre, así que los ejemplos también. Es decir, **hoy el análisis funciona prácticamente en zero-shot** (solo el prompt de arriba). El aprendizaje empieza a notarse cuando publiques prendas y corrijas a la IA.

## 5. Excel / CSV

- `scripts/import-xlsx.ts` (`npm run import:xlsx`) es una **importación única** del Excel viejo, **no** una fuente de ejemplos del prompt. Para cada fila:
  1. Normalizadores **deterministas** (talla, género, fit, estado, precio, marca, subcategoría) que **mandan sobre** lo que diga el modelo.
  2. El resto pasa por el prompt 3.2 (zero-shot, vocabulario cerrado) con el catálogo y los borradores ya importados como contexto, para agrupar variantes del mismo producto.
  3. Genera el texto público (3.4) y lo audita.
  4. Guarda un borrador (`source = "xlsx"`).
- Indirectamente sí alimenta el aprendizaje: los borradores importados que sigan abiertos (`capturing`, `pending_review`, `approved`) entran al catálogo de contexto, y los publicados pueden dar ejemplos y correcciones. El Excel como tal no se mete en el prompt.
- Si quisieras usarlo como "few-shot" explícito (p. ej. 3 filas ejemplo fijas en el prompt de fotos), no existe hoy: habría que añadirlo.

## 6. Dónde queda cada cosa

| Dato | Dónde |
|---|---|
| Original de la foto | R2 privado `originals/{categoría}/{SKU}/{n}.jpg` (solo URL firmada) |
| Recorte completo y web | R2 público `cutout/…` y `web/…` (WebP, caché 1 año `immutable`) |
| Planchada | R2 público `ironed/…-vN.webp` y `ironed-web/…-vN.webp` (con versión) |
| Estado del borrador | `staging.product_drafts` (campos, `field_source`, `field_confidence`, `ai_raw`, `missing_fields`) |
| Fotos del borrador | `staging.draft_images` |
| Tienda | `products` → `product_variants` (+ `variant_images`, `variant_tags`, colores) → `product_items` |
| Privado | `product_item_notes` (specs, defectos, notas de precio, notas internas) |
| Búsqueda | `product_rag_profiles` (texto + embedding 1536 d) |

## 7. Límites conocidos (medidos con tus 14 prendas)

- Análisis de fotos (`gpt-4o-mini`): marca 13/14, manga 14/14, género 13/14, color 13/14. El error de género (jersey de mujer) salió con confianza 0,9: **la confianza la declara el propio modelo y no está calibrada**; un valor "autocompletado" no es un valor verificado.
- La tela casi nunca se deduce de una foto frontal: un Nike Dri-FIT liso puede ser 100 % poliéster o 60/40 algodón/poliéster. Hay que mirarla en la etiqueta.
- El control de calidad del recorte atrapa fallos gruesos, no un contorno ligeramente mal.
- El planchado puede alterar la prenda: por eso nunca se publica sin tu aceptación.
