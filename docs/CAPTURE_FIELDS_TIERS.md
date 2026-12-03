# Campos de captura en tres niveles (propuesta)

Análisis estático de solo lectura del código y de `supabase/migrations`. No se consultó la base en vivo ni se probó en un teléfono: si la base difiere de las migraciones, manda la base.

## 0. Recomendación en corto

1. **Separar "enviar" de "publicar".** El fotógrafo solo envía; el dueño completa y publica. El estado `pending_review` ya existe en el enum de staging (hoy solo lo usa la importación de Excel), así que no hace falta un estado nuevo.
2. **Fundamental para enviar:** foto de frente y de espalda. Encima, 3 preguntas de un toque, todas con "No sé": tipo de prenda, talla de la etiqueta, ¿tiene algún daño? Nada de escribir.
3. **Para publicar:** nombre, subcategoría, precio, estado, talla (o "no indicada" confirmada), color (automático) y nota de estado si hay defectos. `brand`, `gender`, `fit` y `metadata` pasan a opcionales.
4. **No publicar sin precio.** La base no lo permite y el checkout depende de él.
5. **Antes de delegar, cerrar los caminos por los que hoy la IA puede inventar** (sección 4).
6. **Rol propio `capturer`**, no `admin`: un admin ve pedidos con datos de clientes y puede publicar y borrar.

## 1. Inventario de campos hoy

Leyenda "quién": **U** usuario (formulario) · **V** visión ("Analizar con IA") · **Vz** voz o texto dictado · **H** heredado de piezas parecidas (promociones del historial) · **W** "Verificar en la web" (solo sugiere; hay que tocar "Aplicar") · **C** generador de texto público · **A** automático.

### 1.1 Qué bloquea cada acción

| Acción | Qué la bloquea hoy |
|---|---|
| Avanzar entre pasos | Nada. La navegación nunca se bloquea; solo se marca "Falta" en pasos ya visitados. |
| Guardar borrador | Nada obligatorio. Solo validaciones de formato (zod + checks de la tabla): talla XS–XXXL, estado 1–10 en pasos de 0,5, precio > 0, stock ≥ 0, color `#rrggbb`. |
| Publicar | `computeMissingFields` (`src/lib/catalog/schema.ts:167-191`) + `validateForPublish` (`src/actions/admin/publish.ts:30-37`): ver abajo. |

**Verificación de `docs/CAPTURE_PIPELINE.md`: correcto.** El código exige `match_kind, name, brand, category_id, subcategory_id, size, gender, fit, main_color_hex, condition_score, price`, al menos una clave en `metadata` y 2 fotos procesadas. El documento omite además:

- `target_product_id` si es `new_variant`, o `target_variant_id` si es `new_item` (vale también `target_draft_id`).
- El borrador no puede estar `published` ni `discarded`.
- Si cuelga de un borrador hermano, ese debe publicarse antes (`publish.ts:61-65`).
- Las 2 fotos son **cualquier** par procesado; el código no obliga a que sean frente y espalda.

El botón "Publicar" y "Publicar listos" usan la columna guardada `missing_fields` (`CaptureWizard.tsx:111`, `admin/staging/page.tsx:21-23`). Si cambian las reglas, hay que recalcularla en los borradores existentes.

### 1.2 Campo por campo

| Campo (borrador) | Quién lo rellena hoy | ¿Bloquea publicar? |
|---|---|---|
| Fotos (`front`, `back`, `label`, `detail`, `defect`, `extra`) | U | Sí: ≥ 2 procesadas |
| `match_kind` | A (`new_product`), U, Vz (visión no lo cambia: no reporta confianza para él) | Sí (ya viene lleno) |
| `target_product_id` / `target_variant_id` / `target_draft_id` | U, Vz | Solo variante o unidad |
| `match_reason` | Vz, importación Excel | No |
| `name` | U, V, Vz, W | **Sí** |
| `brand` | U, V, Vz | **Sí** |
| `subcategory_id` | U, V, Vz, H | **Sí** |
| `category_id` | A (derivado de la subcategoría) | **Sí** |
| `size` | U, V, Vz | **Sí** |
| `gender` | U, V, Vz, H | **Sí** |
| `also_unisex` | U, V, Vz | No |
| `fit` | U, V, Vz, H, W | **Sí** |
| `fits_like_min` / `fits_like_max` | U, V, Vz, H | No |
| `metadata` (11 claves: team, university, league, player, number, technology, edition, collection, sport, use, material) | U, V, Vz, H, W | **Sí** (≥ 1) |
| `main_color_hex` | A (colores del recorte principal) | **Sí** |
| `secondary_colors` | A | No |
| `tags` | U, V, Vz, H | No |
| `condition_score` | U, Vz, V (el prompt lo desaconseja, el código no lo impide) | **Sí** |
| `condition_note` | U, C | No (ni siquiera con defectos) |
| `description` | U, C | No |
| `price` | U, Vz, V (igual que estado) | **Sí** |
| `compare_at_price` | U, Vz, V | No |
| `stock` | A (1), U, Vz, V | No |
| `defects` | U, V, Vz | No |
| `specs_raw`, `price_notes` | U, Vz | No |
| `internal_notes` | U | No |
| `sku` | A (`SE-0001`, secuencia `staging.sku_seq`) | No |
| `status`, `source`, `transcript`, `ai_raw`, `source_row`, `missing_fields`, `field_confidence`, `field_source`, `published_*`, fechas | A | `status` sí |
| Por foto: `is_main`, `dominant_colors`, `bg_provider`, `cutout_quality`, `needs_review` | A | No ("Recorte dudoso" no bloquea) |
| Por foto: `ironed_*` (planchado) | U lo pide y lo acepta | No |

## 2. Dependencias reales si un campo queda vacío

En **staging** casi todo es nullable (`20260924000001_staging.sql`). `NOT NULL` con valor por defecto: `sku`, `status`, `source`, `also_unisex`, `metadata`, `secondary_colors`, `tags`, `stock`, `defects`, `missing_fields`, `field_confidence`, `field_source`. Es decir: **guardar un borrador con solo fotos ya es posible a nivel de base.**

En **public** (`20260923000000_legacy_public.sql:1251-1328`) los únicos obligatorios relevantes son `products.name`, `product_items.price` y `product_variants.main_img_url`. `product_items.condition` tiene un check de valores (admite NULL). `size`, `gender`, `fit`, `brand`, `subcategory_id` y `main_color_hex` son nullable.

| Campo vacío | Publicación (código actual, si se quitara la exigencia) | Tienda: tarjetas, ficha y filtros | Búsqueda y embedding | Checkout y entrega |
|---|---|---|---|---|
| `name` | Falla: `NOT NULL` | Es el título, SEO y miga de pan | Primera línea del perfil | Título del pedido |
| `price` | Falla: `NOT NULL` | La tarjeta y la ficha llaman `price.toFixed` | Filtro de precio y línea `Price:` | No se puede añadir al carrito (`cart_add` da "Item unavailable") |
| Foto principal | Falla: `main_img_url` `NOT NULL` y código usa `images[0]` | — | — | Imagen del pedido |
| `main_color_hex` | Falla: `getOrCreateColorCluster` lanza error | Sin clúster no sale en el filtro de color | Sin color en el texto | — |
| `subcategory_id` / `category_id` | La base lo permite | **Desaparece del grid `/products`**: `get_products_for_grid_v2` hace `join` interno por subcategoría (línea 824). Sí saldría en home y búsqueda. | Categoría "Unknown" | — |
| `condition_score` | **Trampa:** `conditionLabel(null)` devuelve `"worn"` (`publish.ts:143`). Se publicaría como muy usada. | La ficha oculta "Estado" | Condición falsa en el perfil | El carrito mostraría la etiqueta falsa |
| `size` | La base lo permite | La tarjeta omite la talla, la ficha queda con un hueco, no sale al filtrar por talla | Sin talla | `size_snapshot` nulo: sin problema técnico |
| `brand` | La base lo permite | Sin marca arriba del nombre; no sale en filtro de marca | Peor recuperación y agrupación | — |
| `gender` / `fit` | La base lo permite | Se omiten en la ficha; no salen en esos filtros | Se omiten | — |
| `metadata`, `tags` | La base lo permite; solo lo exige el código | Sin "Detalles" | Peor búsqueda por equipo, deporte, tela | — |
| `description` | Permitido | Ficha sin texto; SEO usa frase genérica | Perfil más pobre | — |
| `condition_note` con defectos | Permitido hoy | **El comprador no lee el defecto**: `defects` va a una tabla privada; lo público es la nota | — | Riesgo de reclamos |
| `match_kind` | Falla: "No se pudo resolver el producto destino" | — | — | — |
| `sku` | Siempre existe en borrador; da la carpeta de fotos en R2 | "Código" en la ficha | — | — |

Notas:

- La búsqueda híbrida solo ve productos con fila en `product_rag_profiles`. La generación del embedding no lanza errores: si falla, la prenda se publica pero no aparece al buscar.
- La entrega y sus tarifas no dependen de ningún campo del producto.
- Sin categoría al subir la foto, los archivos van a la carpeta `uncategorized` en R2. No rompe nada.
- La talla solo admite XS–XXXL. Tallas numéricas (zapatillas, 32, niño) o "única" **no se pueden guardar**, y hoy eso impide publicar.

## 3. Problemas encontrados de paso (no se corrigieron)

1. **Tras dictar, el color figura como faltante** y el botón Publicar queda apagado. `api/admin/extract/route.ts` excluye `main_color_hex` de `current` (líneas 20-22 y 42) y calcula `missing_fields` sobre esa copia incompleta (líneas 68 y 87). Se arregla solo con otro guardado.
2. **La cola de fotos vive dentro del paso Fotos** (`PhotosStep.tsx:60`). Al cambiar de paso se termina el worker (`useCaptureQueue.ts:105-109`) y el trabajo se reanuda al volver; la cola de un borrador no avanza si se abre otro. Importa mucho para un fotógrafo que encadena prendas.
3. El editor de productos publicados no tiene `condition_score`, `condition_note` ni `metadata`, y `updateVariant` no regenera el embedding. Completar **después** de publicar no está soportado hoy (el borrador publicado queda bloqueado).
4. El editor de productos usa `oversized` y el catálogo `oversize` (`ProductEditForm.tsx:297`, `VariantsSection.tsx:159`).
5. El color automático se guarda como si lo hubiera escrito el dueño (`field_source = "user"`), porque pasa por `updateDraft`.

## 4. ¿El autocompletado inventa datos hoy?

**Sí puede.** El prompt pide no inventar, pero casi nada se hace cumplir en código, y la confianza la declara el propio modelo (según `CAPTURE_PIPELINE.md` §7, el error de género salió con 0,9).

Política actual (`confidence.ts`): ≥ 0,80 se autocompleta; 0,45–0,80 **también se escribe**, marcado "Sugerido". Un sugerido cuenta como campo lleno: **se puede publicar sin confirmarlo**, incluso en lote con "Publicar listos" sin abrir el borrador. La frase de evidencia se guarda en `ai_raw` pero no se muestra en la interfaz.

| Campo | Qué dice el prompt | Qué hace cumplir el código | Riesgo |
|---|---|---|---|
| **Talla** | "Principalmente" de la etiqueta; null si no se ve | Solo el enum | **Alto.** No exige que exista foto de etiqueta ni que la evidencia la cite. El enum además empuja tallas fuera de lista hacia XS–XXXL o null. |
| **Marca** | Lista cerrada; si no está, null + `brand_unlisted` | Valida que esté en la lista | Medio. Riesgo de forzar una marca de la lista. Una marca no listada no se guarda, solo genera aviso. |
| **Fit** | Solo si es inequívoco | Nada | **Alto.** Además se **hereda** de piezas con nombre parecido con 0,85–0,90: entra como autocompletado. |
| **Género** | Deducir si es "claramente" femenino o masculino | Nada | **Alto.** Pide una deducción visual, y también se hereda. |
| **Estado** | No inferir con confianza alta | **Nada** | Medio. Con ≥ 0,45 se escribe. |
| **Precio** | Null salvo que se vea en etiqueta | **Nada** | **Alto si hay etiqueta de tienda:** el precio original puede entrar como precio de segunda mano. |
| **Metadata** (material, equipo, jugador) | Solo lo que las fotos respalden | Solo corrige tecnologías de otra marca | Alto. Ver los dos puntos siguientes. |
| **Nombre, tags** | Nombre limpio, 3–5 tags | Formato | Bajo a medio: es redacción, pero puede afirmar equipo o modelo. |

Otros caminos:

- **La herencia sube la confianza.** Al mezclar `metadata` o `tags` heredados con los de la visión, todo el campo recibe 0,85–0,90 aunque la visión dudara (`analyze-photos/route.ts:111-127`).
- **Se hereda de borradores sin revisar** (`catalogContext.ts:29`): una suposición de la IA en una prenda puede propagarse a la siguiente.
- **Voz no descarta nada.** Todo valor no vacío se escribe, sin importar la confianza, puede pisar lo escrito a mano, y los campos sin confianza propia (nombre, tags, defectos, calce) quedan marcados como del usuario (`extract/route.ts:52-77`).
- **Texto público:** `condition_note` es obligatoria en la salida del modelo. Sin estado ni defectos, puede redactar una afirmación sobre el estado sin base (inferido del esquema, no probado).
- **Web:** correcto. Solo sugiere, y sin citas no declara coincidencia.

### Reglas propuestas (en código, no solo en el prompt)

1. La visión **nunca** escribe `price`, `compare_at_price` ni `condition_score`.
2. `size`: solo si existe foto `label`, el modelo devuelve el **texto literal** de la etiqueta y el código lo mapea a la lista. Si no, null.
3. `size`, `brand`, `fit`, `gender`: bajo 0,80 no se escriben en el campo; se muestran como chip de sugerencia.
4. `fit`, `gender`, `fits_like` y `material` no se heredan. La herencia sale solo de productos publicados y no eleva la confianza de lo que vio la visión.
5. Publicar exige confirmar todo sugerido en campos demandatorios.

## 5. Dos momentos: enviar y publicar

### (a) El fotógrafo envía un borrador

Viable sin tocar restricciones de las tablas: staging admite casi todo vacío. Falta una acción "Enviar" (`status = 'pending_review'`, `submitted_at`, `created_by`).

### (b) El producto sale a la tienda

| Alternativa | Qué implica | Veredicto |
|---|---|---|
| Publicar incompleto automáticamente | Hay que inventar precio o hacer nullable `price` y rehacer tarjetas, ficha, filtros y carrito; `condition` mentiría; sin subcategoría no sale en el grid | **No** |
| "Enviado, pendiente de completar"; el dueño termina y publica con un mínimo reducido | Cambios acotados en la regla de publicación y 2 componentes de tienda | **Recomendado** |
| Publicar incompleto con "Consultar precio" y venta por WhatsApp | Nuevo tipo de producto no comprable | Solo si el dueño lo quiere; es otro proyecto |

**Sin precio:** no se publica. **Sin talla:** se puede publicar solo si el dueño marca "talla no visible"; la tarjeta y la ficha deberían decir "Talla no indicada" (idealmente con medidas en la descripción). La base guarda `size = NULL`; no conviene añadir un valor "desconocida" a la lista de tallas, porque ensuciaría filtros.

### Nombre provisional cuando no hay coincidencia

- En listas del admin, **calcularlo al mostrar**: `[subcategoría] [marca] · SE-0042`, o `Prenda · SE-0042` si no hay nada.
- **No guardarlo en `name`** mientras sea borrador: los borradores con nombre entran al catálogo de contexto de la IA y a la herencia, y nombres genéricos los contaminarían.
- Al publicar, precargar el campo con el nombre de la visión, y si no hay, con `[tipo] [marca] [color]` (sin SKU) para aceptarlo con un toque. Los nombres de subcategoría vienen en plural ("Polos manga corta"): hará falta una forma singular.

### Rol del fotógrafo

Hoy solo existe `admin` (`public.is_admin()` mira `users.role = 'admin'`). Darle admin le da pedidos con nombres y teléfonos, entregas, publicación y borrado definitivo. **Recomendado: rol `capturer`** que solo puede:

- crear borradores y subir, reordenar o borrar fotos **de sus propios** borradores sin enviar;
- responder las 3 preguntas y enviar;
- ver su lista de enviados.

No puede publicar, poner precio (salvo decisión contraria), descartar ajenos, planchar, verificar en la web ni entrar a `/admin`. Como las acciones usan la clave de servicio, la autorización hay que imponerla **en el código**: comprobar dueño del borrador y de la foto, y lista blanca de campos (hoy `updateDraft` acepta `status`, `field_source` y `ai_raw`, y `updateDraftImage` no comprueba a quién pertenece la imagen). Las políticas RLS de staging pueden seguir solo para admin.

## 6. Propuesta de tres niveles

- **Fundamental:** lo pide la pantalla del fotógrafo. Solo las fotos bloquean el envío; las preguntas admiten "No sé".
- **Demandatorio:** necesario para publicar; se autocompleta cuando hay base y lo confirma el dueño.
- **Opcional:** nunca bloquea.

| Campo | Nivel | Quién lo completa | Si no se sabe | Cambios necesarios |
|---|---|---|---|---|
| Foto frente + espalda | Fundamental | Fotógrafo | No se puede enviar | Exigir esos dos roles al enviar |
| Tipo de prenda (`subcategory_id`) | Fundamental (1 toque) y demandatorio al publicar | Fotógrafo; la visión preselecciona | NULL; el dueño elige | Chips grandes + "No sé" |
| Talla (`size`) | Fundamental (1 toque) y demandatorio al publicar | Fotógrafo leyendo la etiqueta; visión con regla de etiqueta | "No se ve" → NULL + marca en `unknown_fields` | Columna nueva; la regla de publicación la acepta; texto "Talla no indicada" |
| ¿Tiene daño? | Fundamental (1 toque) | Fotógrafo (si "Sí", foto de defecto) | "No sé" → NULL | Columna nueva `has_damage` (distinta de `defects`, que pide tipo, zona y gravedad) |
| Foto de etiqueta | Pedida, no bloquea | Fotógrafo | "Sin etiqueta" | Casilla destacada |
| `sku` | Automático | Sistema | — | Ninguno |
| `match_kind` | Automático | Sistema (`new_product`); el dueño reagrupa | `new_product` | Oculto para el fotógrafo |
| `main_color_hex`, `secondary_colors` | Automático (demandatorio) | Recorte de la foto frontal | El dueño elige si falló el recorte | Selector manual de color; marcarlo como automático |
| `category_id` | Automático | Derivado | NULL | Ninguno |
| `name` | Demandatorio | Visión; dueño | Provisional calculado | `provisionalName()`; precarga al publicar |
| `price` | Demandatorio | Dueño | NULL; no se publica | Bloquear a la visión |
| `condition_score` | Demandatorio | Dueño (el fotógrafo solo avisa del daño) | NULL; no se publica | Bloquear a la visión; quitar el caso `"worn"` por nulo |
| `condition_note` | Demandatorio **si hay defectos o `has_damage`** | Texto IA; dueño revisa | Vacía si no hay defectos | Nueva condición de publicación |
| `defects` | Opcional | Visión sobre la foto de defecto; dueño | Lista vacía | Ninguno |
| `brand` | Opcional (recomendado) | Visión solo con logo o etiqueta; dueño | NULL, sin texto inventado | Quitar de obligatorios; guardar `brand_unlisted` como sugerencia |
| `gender` | Opcional (recomendado) | Visión como sugerencia; dueño | NULL | Quitar de obligatorios; sin herencia |
| `fit` | Opcional | Dueño; visión solo ≥ 0,80 | NULL | Quitar de obligatorios; sin herencia |
| `metadata` | Opcional | Visión | `{}` | Quitar la exigencia de ≥ 1 |
| `tags` | Opcional | Visión | `[]` | Ninguno |
| `description` | Opcional | Texto IA al enviar o publicar | NULL | Revisar que no afirme nada sin datos |
| `fits_like_min/max`, `also_unisex` | Opcional | Dueño | NULL / false | Sin herencia |
| `compare_at_price` | Opcional | Dueño | NULL | Bloquear a la visión |
| `stock` | Opcional | Sistema | 1 | Ninguno |
| `specs_raw`, `price_notes`, `internal_notes` | Opcional | Dueño | NULL | Ninguno |
| Planchado | Opcional | Dueño | Se publica el recorte | Fuera de la pantalla del fotógrafo |

Resultado: el fotógrafo pasa de más de 10 campos a **2 fotos y 3 toques**; para publicar se pasa de 11 campos + metadata a **5 decisiones reales del dueño** (nombre, tipo, talla, estado, precio), la mayoría ya precargadas.

## 7. Flujo del fotógrafo y tiempos

Los tiempos son **estimaciones, no mediciones**. El único dato medido es el análisis de visión (5–8 s, comentario en `analyze-photos/route.ts:17`) y la referencia del dueño de ~10 min por producto hoy.

| Paso | Acción | Tiempo activo estimado |
|---|---|---|
| 1 | Abre "Capturar" (app instalada) → "Nueva prenda" | 3 s |
| 2 | Foto de frente | 10–20 s |
| 3 | Foto de espalda (voltear la prenda) | 10–20 s |
| 4 | Foto de etiqueta, o "Sin etiqueta" | 10–20 s |
| 5 | Toca tipo de prenda | 3 s |
| 6 | Toca talla o "No se ve" | 3 s |
| 7 | ¿Daño? No / Sí (+ foto) / No sé | 3 s (+15–25 s) |
| 8 | "Enviar y siguiente" | 2 s |
| | **Total por prenda** | **≈ 45–75 s sin daño; ≈ 1,5 min con daño** |

Detrás, sin que espere: subir originales, quitar fondo, subir recortes, analizar con IA. El tiempo de quitar fondo en su teléfono **no está medido** (la primera vez además descarga el modelo). Para que no espere, la cola debe funcionar fuera del paso Fotos y entre varios borradores, la pantalla debe mostrar "N fotos subiendo, no cierres" y el análisis debe lanzarse solo cuando estén listas. Con la cola actual, "Enviar y siguiente" dejaría fotos a medias.

Tiempo del dueño para completar y publicar: estimado 1–2 min por prenda (precio, estado, confirmar sugerencias).

## 8. Plan de implementación

### Fase 0 — Que no invente (hacer primero)

**Estado: implementada (2026-12-03), commit `f47eb07`. Sin migración.** Las secciones 3 (punto 1) y 4 describen el comportamiento anterior. Verificado con 306 pruebas, `typecheck` y `eslint` de lo tocado; **no** probado con fotos ni dictados reales.

- Visión: no escribe precio, precio antes, notas de precio ni estado. Talla solo con foto de etiqueta y texto leído que coincida. Talla, marca, fit, género, calce y "también unisex" bajo 0,80 quedan vacíos con un aviso.
- Herencia: solo de productos publicados; solo subcategoría, tags y metadata (sin material). `catalogContext.ts` no cambió: el filtro está en `history.ts`.
- Dictado: lo que escribiste solo cambia si lo mencionas; bajo 0,45 no se escribe; el color ya no figura como faltante.
- Texto público: sin estado ni defectos no se genera nota de estado.
- Límites: la confianza la sigue declarando el modelo (un género erróneo con 0,9 todavía pasa); el nombre propuesto puede mencionar una marca que quedó vacía; los borradores y análisis ya guardados conservan sus valores.
- Hasta la Fase 1 quedan más campos vacíos y hay que completarlos a mano para publicar.

| Archivo | Cambio |
|---|---|
| `src/lib/catalog/aiGuards.ts` (nuevo) | Reglas de la sección 4, puras y con tests |
| `src/lib/catalog/visionExtract.ts` | Pedir el texto literal de la etiqueta; endurecer talla, género y fit |
| `src/app/api/admin/analyze-photos/route.ts` | Aplicar las reglas; no elevar confianza al mezclar herencia |
| `src/lib/catalog/history.ts`, `catalogContext.ts` | Herencia solo de publicados; sin `fit`, `gender`, `fits_like`, `material` |
| `src/app/api/admin/extract/route.ts` | Corregir el color faltante; no pisar valores del usuario sin corrección explícita; descartar confianza baja |
| `src/lib/catalog/copywriter.ts` | `condition_note` vacía si no hay estado ni defectos |

### Fase 1 — Tres niveles y publicación reducida

**Estado: implementada (2026-12-03), sin commit. Sin migración.** Donde esta sección difiera de las secciones 5, 6 y 9, manda esta.

Decisiones del dueño:

- Subir no exige datos: la prenda queda en revisión (staging), oculta al público.
- Bloquean publicar: tipo de producto, nombre, marca, categoría y subcategoría, talla, color, estado, precio y 2 fotos.
- No bloquean: género (vacío se publica como **Unisex**, sin escribirlo en el borrador), fit, detalles y nota de estado.
- Sin tallas fuera de XS–XXXL; no existe "publicar sin talla".
- Los embeddings se generan solo al publicar (ya era así).

Qué cambió:

| Archivo | Cambio |
|---|---|
| `src/lib/catalog/schema.ts` | Nueva lista obligatoria; `computePendingFields`; `DEFAULT_GENDER`; los requisitos retirados se filtran al leer borradores antiguos |
| `src/lib/catalog/confidence.ts` | `unconfirmedFields`: un dato obligatorio sugerido por la IA bajo 0,80 bloquea hasta confirmarlo |
| `src/actions/admin/publish.ts`, `src/lib/staging/draftToPreview.ts` | Revalidar con la regla nueva; género Unisex por defecto al publicar y en la vista previa |
| `src/actions/admin/staging.ts`, `src/lib/staging/db.ts` | La lista entrega sugeridos sin confirmar y nombre sugerido |
| `ReviewStep`, `CaptureWizard`, `VariantStep` | Sección para confirmar sugerencias y lista de pendientes que no bloquean |
| `src/lib/catalog/provisionalName.ts` (nuevo), `ProductStep`, `DraftCard` | Nombre genérico ("Polo Nike azul") sin costo de IA; se guarda solo si el dueño lo acepta |
| `admin/staging/page.tsx`, `DraftCard.tsx` | "Publicar listos" excluye lo que falta confirmar |
| `src/lib/catalog/history.ts` | Un valor vacío ya no cuenta como corrección |

No se hizo (frente a la propuesta original): la migración, "Talla no indicada" y el script de recálculo no hacen falta con estas reglas; `has_damage`, `created_by` y `submitted_at` pasan a la Fase 2. Editar un producto ya publicado sigue sin regenerar su embedding.

### Fase 2 — Pantalla y rol del fotógrafo

| Archivo | Cambio |
|---|---|
| Migración `..._capturer_role.sql` | Función `public.is_capturer()`; el rol se asigna a mano en `users.role` |
| `src/lib/auth/isAdmin.ts` (o `staff.ts` nuevo) | `getStaffUser()` con rol |
| `src/actions/admin/staging.ts` | `submitDraft`; comprobar propietario; lista blanca de campos para `capturer` |
| `api/admin/r2/presign`, `api/admin/bg` | Admitir `capturer` sobre sus borradores; límite de uso del respaldo de pago en `bg` |
| `src/lib/capture/analyzeDraft.ts` (nuevo) | Mover la lógica del route y lanzarla en servidor tras el envío |
| `src/lib/capture/queue.ts`, `src/hooks/useCaptureQueue.ts` | Procesador global de la cola, independiente del paso y del borrador |
| `src/app/(app)/captura/` y `src/components/capture/QuickCapture.tsx` (nuevos) | Una sola pantalla: fotos, 3 toques, enviar |
| `src/lib/auth/routes.ts`, manifiesto PWA | Proteger `/captura` y hacerla instalable |
| `admin/staging/page.tsx` | Filtro "Enviados", quién envió, edición rápida de precio y estado |

### Verificación mínima

- Tests: enviar con solo 2 fotos; publicar sin género, fit ni metadata; no publicar sin marca, talla, precio, estado o subcategoría; la visión no escribe precio; talla sin etiqueta queda nula.
- Manual en el teléfono del fotógrafo: 5 prendas seguidas, con red móvil, midiendo tiempo activo y de proceso.
- Con un usuario `capturer`: confirmar que no puede publicar, ver pedidos ni tocar borradores ajenos.

## 9. Decisiones que solo el dueño puede tomar

1. ¿El fotógrafo pone **precio**? (Recomendado: no.)
2. ¿El fotógrafo puntúa el **estado**, o solo avisa si hay daño? (Recomendado: solo avisa.)
3. ¿Se publica una prenda **sin talla visible**? ¿Con medidas obligatorias en ese caso?
4. ¿**Marca** y **género** quedan opcionales? Sin ellos la prenda no sale en esos filtros.
5. ¿Hay prendas con **tallas numéricas, de niño, única o calzado**? Si las hay, hay que ampliar la lista (migración y filtros).
6. ¿Se aceptan **nombres genéricos** en la tienda ("Polo Nike azul")?
7. ¿Quiere vender sin precio por WhatsApp ("Consultar")? Implica otro flujo.
8. ¿El fotógrafo puede usar el **respaldo de pago** para quitar fondo y el dictado, y con qué tope?
9. ¿Puede el fotógrafo **corregir** un envío antes de que el dueño lo tome?
10. ¿El análisis con IA corre **solo** al enviar (gasto por prenda) o lo lanza el dueño?
